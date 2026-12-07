import {
  Activity,
  CalendarDays,
  Crown,
  Gem,
  Gift,
  type IconType,
  LayoutDashboard,
  Medal,
  MessageSquare,
  ShieldCheck,
  SlidersIcon,
  Swords,
  Trophy,
  Users,
} from "@/kit/icons";

/** Icons a game section can name in `section.json` (a few common ones; the rest fall back). */
/** Keys are the icon names a section.json may use (the old lucide names, plus the set's own). */
const ICONS: Record<string, IconType> = {
  activity: Activity,
  "calendar-days": CalendarDays,
  calendar: CalendarDays,
  crown: Crown,
  gem: Gem,
  gift: Gift,
  "layout-dashboard": LayoutDashboard,
  sections: LayoutDashboard,
  medal: Medal,
  "message-square": MessageSquare,
  "shield-check": ShieldCheck,
  sliders: SlidersIcon,
  "sliders-horizontal": SlidersIcon,
  swords: Swords,
  trophy: Trophy,
  users: Users,
};

export function sectionIcon(name: string): IconType {
  return ICONS[name] ?? LayoutDashboard;
}
