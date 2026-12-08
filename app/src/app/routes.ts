import type { ComponentType, SVGProps } from 'react';
import {
  CalendarDays,
  ChartColumn,
  Compass,
  Activity,
  Dumbbell,
  LayoutGrid,
  SlidersHorizontal,
  Utensils,
} from 'lucide-react';

export type IconType = ComponentType<SVGProps<SVGSVGElement> & { size?: number | string }>;

export type PageId = 'today' | 'train' | 'fuel' | 'recover' | 'progress' | 'coach' | 'schedule' | 'settings';

export type RouteDef = {
  id: PageId;
  path: string;
  label: string;
  icon: IconType;
  /** Mobile placement (decision D2): five primary bottom tabs; Coach/Schedule/Settings in the header menu. */
  placement: 'tab' | 'menu';
};

export const routes: readonly RouteDef[] = [
  { id: 'today', path: '/', label: 'Today', icon: LayoutGrid, placement: 'tab' },
  { id: 'train', path: '/train', label: 'Train', icon: Dumbbell, placement: 'tab' },
  { id: 'fuel', path: '/fuel', label: 'Fuel', icon: Utensils, placement: 'tab' },
  { id: 'recover', path: '/recover', label: 'Recover', icon: Activity, placement: 'tab' },
  { id: 'progress', path: '/progress', label: 'Progress', icon: ChartColumn, placement: 'tab' },
  { id: 'coach', path: '/coach', label: 'Coach', icon: Compass, placement: 'menu' },
  { id: 'schedule', path: '/schedule', label: 'Schedule', icon: CalendarDays, placement: 'menu' },
  { id: 'settings', path: '/settings', label: 'Settings', icon: SlidersHorizontal, placement: 'menu' },
];

export const tabRoutes = routes.filter((r) => r.placement === 'tab');
export const menuRoutes = routes.filter((r) => r.placement === 'menu');

/** Unknown paths fall back to Today. */
export const routeFor = (path: string): RouteDef => routes.find((r) => r.path === path) ?? routes[0]!;
