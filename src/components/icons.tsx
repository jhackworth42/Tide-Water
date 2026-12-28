import {
  ArrowLeftRight, Banknote, BookOpen, Car, Circle, CircleHelp, Coffee, CreditCard, Dog, Dumbbell, FileText, Fuel,
  Gift, HeartPulse, House, Landmark, Percent, Plane, Plus, Receipt, Repeat, Shield, Shirt, ShoppingBag,
  ShoppingBasket, Sofa, Sparkles, Baby, Ticket, TrendingUp, Utensils, Wifi, Wine, Wrench, Zap, type LucideIcon,
} from "lucide-react";
import { cn } from "./ui";

export const ICONS: Record<string, LucideIcon> = {
  home: House, zap: Zap, wifi: Wifi, sofa: Sofa, "shopping-basket": ShoppingBasket, utensils: Utensils, coffee: Coffee,
  wine: Wine, fuel: Fuel, car: Car, shield: Shield, "shopping-bag": ShoppingBag, shirt: Shirt, ticket: Ticket,
  repeat: Repeat, dumbbell: Dumbbell, sparkles: Sparkles, plane: Plane, "heart-pulse": HeartPulse, "book-open": BookOpen,
  gift: Gift, receipt: Receipt, landmark: Landmark, "file-text": FileText, circle: Circle, banknote: Banknote,
  percent: Percent, plus: Plus, "arrow-left-right": ArrowLeftRight, "credit-card": CreditCard, "trending-up": TrendingUp,
  dog: Dog, baby: Baby, wrench: Wrench, "circle-help": CircleHelp,
};

export function CategoryIcon({ icon, color, size = "md" }: { icon?: string | null; color?: string | null; size?: "sm" | "md" }) {
  const Icon = ICONS[icon ?? ""] ?? CircleHelp;
  const c = color ?? "#8b95a7";
  return (
    <span
      aria-hidden
      className={cn("inline-flex shrink-0 items-center justify-center rounded-full", size === "sm" ? "size-6" : "size-9")}
      style={{ background: `color-mix(in srgb, ${c} 18%, transparent)`, color: `color-mix(in srgb, ${c} 78%, var(--text))` }}
    >
      <Icon className={size === "sm" ? "size-3.5" : "size-4.5"} />
    </span>
  );
}
