import {
  ArrowRightLeft, ChartNoAxesColumn, CreditCard, Gift, LayoutDashboard, Lightbulb, ListChecks, PiggyBank, Repeat,
  Settings as SettingsIcon, Target, TrendingUp, Wallet, type LucideIcon,
} from "lucide-react";

export type NavItem = { href: string; label: string; icon: LucideIcon };
export const NAV: NavItem[] = [
  { href: "/", label: "Overview", icon: LayoutDashboard },
  { href: "/transactions", label: "Transactions", icon: ArrowRightLeft },
  { href: "/budgets", label: "Budgets", icon: PiggyBank },
  { href: "/cash-flow", label: "Cash flow", icon: ChartNoAxesColumn },
  { href: "/accounts", label: "Accounts", icon: Wallet },
  { href: "/cards", label: "Cards & credits", icon: CreditCard },
  { href: "/card-benefits", label: "Card Benefits", icon: Gift },
  { href: "/investments", label: "Investments", icon: TrendingUp },
  { href: "/recurring", label: "Recurring", icon: Repeat },
  { href: "/goals", label: "Goals", icon: Target },
  { href: "/insights", label: "Insights", icon: Lightbulb },
  { href: "/rules", label: "Rules & categories", icon: ListChecks },
  { href: "/settings", label: "Settings", icon: SettingsIcon },
];
