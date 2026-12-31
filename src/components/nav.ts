import {
  ArrowRightLeft, BadgeDollarSign, ChartNoAxesColumn, CreditCard, Gift, Landmark, LayoutDashboard, Lightbulb, ListChecks, PiggyBank, Repeat,
  Settings as SettingsIcon, Target, TrendingUp, type LucideIcon,
} from "lucide-react";

export type NavItem = { href: string; label: string; icon: LucideIcon };
export const NAV: NavItem[] = [
  { href: "/", label: "Home", icon: LayoutDashboard },
  { href: "/transactions", label: "Transactions", icon: ArrowRightLeft },
  { href: "/budgets", label: "Budgets", icon: PiggyBank },
  { href: "/cash-flow", label: "Cash flow", icon: ChartNoAxesColumn },
  { href: "/capital", label: "Capital", icon: Landmark },
  { href: "/cards", label: "Cards & credits", icon: CreditCard },
  { href: "/card-benefits", label: "Card Benefits", icon: Gift },
  { href: "/money-back", label: "Money back", icon: BadgeDollarSign },
  { href: "/investing", label: "Investing", icon: ChartNoAxesColumn },
  { href: "/investments", label: "Investments", icon: TrendingUp },
  { href: "/recurring", label: "Recurring", icon: Repeat },
  { href: "/goals", label: "Goals", icon: Target },
  { href: "/insights", label: "Insights", icon: Lightbulb },
  { href: "/rules", label: "Rules & categories", icon: ListChecks },
  { href: "/settings", label: "Settings", icon: SettingsIcon },
];
