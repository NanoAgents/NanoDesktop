import Banknote from '@lucide/svelte/icons/banknote';
import BookOpen from '@lucide/svelte/icons/book-open';
import Braces from '@lucide/svelte/icons/braces';
import Brain from '@lucide/svelte/icons/brain';
import Briefcase from '@lucide/svelte/icons/briefcase';
import ChartLine from '@lucide/svelte/icons/chart-line';
import Dumbbell from '@lucide/svelte/icons/dumbbell';
import Feather from '@lucide/svelte/icons/feather';
import FileText from '@lucide/svelte/icons/file-text';
import FlaskConical from '@lucide/svelte/icons/flask-conical';
import Flower2 from '@lucide/svelte/icons/flower-2';
import Folder from '@lucide/svelte/icons/folder';
import Gift from '@lucide/svelte/icons/gift';
import Globe from '@lucide/svelte/icons/globe';
import GraduationCap from '@lucide/svelte/icons/graduation-cap';
import Heart from '@lucide/svelte/icons/heart';
import KeyRound from '@lucide/svelte/icons/key-round';
import Music from '@lucide/svelte/icons/music';
import PawPrint from '@lucide/svelte/icons/paw-print';
import Palette from '@lucide/svelte/icons/palette';
import Pencil from '@lucide/svelte/icons/pencil';
import Plane from '@lucide/svelte/icons/plane';
import Popcorn from '@lucide/svelte/icons/popcorn';
import Puzzle from '@lucide/svelte/icons/puzzle';
import Scale from '@lucide/svelte/icons/scale';
import Stethoscope from '@lucide/svelte/icons/stethoscope';
import Terminal from '@lucide/svelte/icons/terminal';
import Weight from '@lucide/svelte/icons/weight';
import Wrench from '@lucide/svelte/icons/wrench';
import type { ProjectIcon } from './projectIcons';

/** One Lucide glyph per project icon, imported one by one so the bundle takes only these. */
export const PROJECT_ICON_COMPONENTS: Record<ProjectIcon, typeof Folder> = {
  folder: Folder,
  money: Banknote,
  book: BookOpen,
  'graduation-cap': GraduationCap,
  pencil: Pencil,
  feather: Feather,
  braces: Braces,
  terminal: Terminal,
  music: Music,
  popcorn: Popcorn,
  tools: Wrench,
  palette: Palette,
  stethoscope: Stethoscope,
  puzzle: Puzzle,
  lotus: Flower2,
  briefcase: Briefcase,
  chart: ChartLine,
  weight: Weight,
  dumbbell: Dumbbell,
  document: FileText,
  scales: Scale,
  globe: Globe,
  plane: Plane,
  key: KeyRound,
  paw: PawPrint,
  flask: FlaskConical,
  brain: Brain,
  heart: Heart,
  gift: Gift,
};

/** The default folder of an expanded project. */
export { default as FolderOpen } from '@lucide/svelte/icons/folder-open';
