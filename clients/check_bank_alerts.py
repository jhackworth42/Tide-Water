#!/usr/bin/env python3
"""Check Tidewater payment warnings after a scheduled bank-data refresh.

Uses the same FINANCE_APP_URL, FINANCE_API_TOKEN, and CURSOR_API_KEY as
push_ledger.py. A private app needs both keys. No bank credentials or financial
amounts are sent in notifications. Choose --notify-mac or --email to deliver a
private, generic reminder. The app itself does not schedule this script or store
SMTP or notification credentials.
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import os
from pathlib import Path
import smtplib
import ssl
import subprocess
import sys
import urllib.request
from email.message import EmailMessage
from urllib.parse import urlsplit


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def fetch(url: str) -> dict:
    u = urlsplit(url)
    if u.scheme != "https" and not (u.scheme == "http" and u.hostname in ("localhost", "127.0.0.1", "::1")):
        raise ValueError("Use HTTPS for the app or local HTTP for development")
    headers = {"Authorization": "Bearer " + os.environ["FINANCE_API_TOKEN"]}
    if os.environ.get("CURSOR_API_KEY"):
        headers["x-cursor-app-token"] = os.environ["CURSOR_API_KEY"]
    request = urllib.request.Request(url.rstrip("/") + "/api/v1/bank-alerts", headers=headers)
    with urllib.request.build_opener(NoRedirect).open(request, timeout=30) as response:
        if "application/json" not in response.headers.get("Content-Type", ""):
            raise ValueError("Expected JSON from the authenticated app")
        data = json.load(response)
        if not isinstance(data.get("alerts"), list):
            raise ValueError("Unexpected response from bank alerts endpoint")
        return data


def notify(message: str, args: argparse.Namespace) -> None:
    if args.notify_mac:
        # Fixed script, message passed as argv, not interpolated into executable source.
        subprocess.run(["osascript", "-e", "on run argv", "-e",
                        'display notification (item 1 of argv) with title "Tidewater · Payment Watch"',
                        "-e", "end run", message], check=True)
    if args.email:
        note = EmailMessage()
        note["From"] = os.environ["TIDEWATER_SMTP_FROM"]
        note["To"] = os.environ["TIDEWATER_ALERT_TO"]
        note["Subject"] = "Tidewater · Payment Watch"
        note.set_content(message + "\n\nOpen your private Tidewater app to review the details.")
        with smtplib.SMTP_SSL(os.environ["TIDEWATER_SMTP_HOST"],
                             int(os.environ.get("TIDEWATER_SMTP_PORT", "465")),
                             context=ssl.create_default_context(), timeout=30) as smtp:
            smtp.login(os.environ["TIDEWATER_SMTP_USER"], os.environ["TIDEWATER_SMTP_PASSWORD"])
            smtp.send_message(note)


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--url", default=os.environ.get("FINANCE_APP_URL"))
    channel = p.add_mutually_exclusive_group()
    channel.add_argument("--notify-mac", action="store_true", help="macOS desktop notification")
    channel.add_argument("--email", action="store_true", help="SMTP over TLS, configured with environment variables")
    p.add_argument("--state", type=Path, default=Path.home() / ".tidewater" / "bank-alerts.json",
                   help="deduplication state (only date and hash, no financial data)")
    args = p.parse_args()
    if not args.url or not os.environ.get("FINANCE_API_TOKEN"):
        p.error("Set FINANCE_APP_URL and FINANCE_API_TOKEN")
    if args.email:
        for key in ("TIDEWATER_SMTP_FROM", "TIDEWATER_ALERT_TO", "TIDEWATER_SMTP_HOST", "TIDEWATER_SMTP_USER", "TIDEWATER_SMTP_PASSWORD"):
            if not os.environ.get(key):
                p.error("Set " + key)
    try:
        data = fetch(args.url)
        alerts = data["alerts"]
        urgent = sum(a["severity"] == "urgent" for a in alerts)
        warning = sum(a["severity"] == "warning" for a in alerts)
        notice = sum(a["severity"] == "notice" for a in alerts)
        msg = (f"{urgent} projected shortfall(s), {warning} warning(s), "
               f"{notice} funded payment reminder(s). Open Tidewater to review.")
        # Re-notify the next day if still unresolved, or immediately on a changed
        # set of warnings. Store a hash only; no account names or values on disk.
        signature = hashlib.sha256(json.dumps({"url": args.url, "alerts": alerts},
                                            sort_keys=True).encode()).hexdigest()
        day = data["today"]
        should_notify = bool(alerts)
    except Exception:
        # Generic failure so logs/lock screens don't expose account data or keys.
        msg = "Could not check payment warnings. Verify the scheduled sync and private app."
        signature = hashlib.sha256((args.url + ":failed").encode()).hexdigest()
        day = datetime.date.today().isoformat()
        should_notify = True
        failed = True
    else:
        failed = False
    print(msg)
    if args.notify_mac or args.email:
        try:
            prior = json.loads(args.state.read_text())
        except (OSError, ValueError):
            prior = {}
        current = {"date": day, "signature": signature}
        if should_notify and prior != current:
            try:
                notify(msg, args)
            except Exception:
                sys.exit("Payment Watch could not deliver the notification. Check channel configuration.")
        args.state.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        tmp = args.state.with_suffix(".tmp")
        # The state contains only a hash and date; restrict permissions anyway.
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump(current, f)
        tmp.replace(args.state)
    if failed:
        sys.exit(1)


if __name__ == "__main__":
    main()
