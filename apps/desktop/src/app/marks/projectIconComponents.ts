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
import Rocket from '@lucide/svelte/icons/rocket';
import Lightbulb from '@lucide/svelte/icons/lightbulb';
import Target from '@lucide/svelte/icons/target';
import Star from '@lucide/svelte/icons/star';
import Flame from '@lucide/svelte/icons/flame';
import Zap from '@lucide/svelte/icons/zap';
import Flag from '@lucide/svelte/icons/flag';
import Trophy from '@lucide/svelte/icons/trophy';
import Crown from '@lucide/svelte/icons/crown';
import Gem from '@lucide/svelte/icons/gem';
import House from '@lucide/svelte/icons/house';
import Building2 from '@lucide/svelte/icons/building-2';
import Landmark from '@lucide/svelte/icons/landmark';
import Store from '@lucide/svelte/icons/store';
import ShoppingCart from '@lucide/svelte/icons/shopping-cart';
import ShoppingBag from '@lucide/svelte/icons/shopping-bag';
import Package from '@lucide/svelte/icons/package';
import Truck from '@lucide/svelte/icons/truck';
import Car from '@lucide/svelte/icons/car';
import Bike from '@lucide/svelte/icons/bike';
import Ship from '@lucide/svelte/icons/ship';
import MapPin from '@lucide/svelte/icons/map-pin';
import Compass from '@lucide/svelte/icons/compass';
import Mountain from '@lucide/svelte/icons/mountain';
import Leaf from '@lucide/svelte/icons/leaf';
import TreePine from '@lucide/svelte/icons/tree-pine';
import Sun from '@lucide/svelte/icons/sun';
import Cloud from '@lucide/svelte/icons/cloud';
import Camera from '@lucide/svelte/icons/camera';
import Clapperboard from '@lucide/svelte/icons/clapperboard';
import Image from '@lucide/svelte/icons/image';
import Mic from '@lucide/svelte/icons/mic';
import Headphones from '@lucide/svelte/icons/headphones';
import Gamepad2 from '@lucide/svelte/icons/gamepad-2';
import Dices from '@lucide/svelte/icons/dices';
import Monitor from '@lucide/svelte/icons/monitor';
import Smartphone from '@lucide/svelte/icons/smartphone';
import Cpu from '@lucide/svelte/icons/cpu';
import Server from '@lucide/svelte/icons/server';
import Database from '@lucide/svelte/icons/database';
import Bot from '@lucide/svelte/icons/bot';
import Bug from '@lucide/svelte/icons/bug';
import Shield from '@lucide/svelte/icons/shield';
import Lock from '@lucide/svelte/icons/lock';
import Mail from '@lucide/svelte/icons/mail';
import MessageCircle from '@lucide/svelte/icons/message-circle';
import Phone from '@lucide/svelte/icons/phone';
import Megaphone from '@lucide/svelte/icons/megaphone';
import Users from '@lucide/svelte/icons/users';
import Calendar from '@lucide/svelte/icons/calendar';
import Clock from '@lucide/svelte/icons/clock';
import Bell from '@lucide/svelte/icons/bell';
import Newspaper from '@lucide/svelte/icons/newspaper';
import Languages from '@lucide/svelte/icons/languages';
import Calculator from '@lucide/svelte/icons/calculator';
import Wallet from '@lucide/svelte/icons/wallet';
import PiggyBank from '@lucide/svelte/icons/piggy-bank';
import Hammer from '@lucide/svelte/icons/hammer';
import Scissors from '@lucide/svelte/icons/scissors';
import Ruler from '@lucide/svelte/icons/ruler';
import Microscope from '@lucide/svelte/icons/microscope';
import Atom from '@lucide/svelte/icons/atom';
import Pill from '@lucide/svelte/icons/pill';
import Coffee from '@lucide/svelte/icons/coffee';
import Utensils from '@lucide/svelte/icons/utensils';
import Shirt from '@lucide/svelte/icons/shirt';
import Cat from '@lucide/svelte/icons/cat';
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
  rocket: Rocket,
  lightbulb: Lightbulb,
  target: Target,
  star: Star,
  flame: Flame,
  zap: Zap,
  flag: Flag,
  trophy: Trophy,
  crown: Crown,
  gem: Gem,
  house: House,
  building: Building2,
  landmark: Landmark,
  store: Store,
  'shopping-cart': ShoppingCart,
  'shopping-bag': ShoppingBag,
  package: Package,
  truck: Truck,
  car: Car,
  bike: Bike,
  ship: Ship,
  'map-pin': MapPin,
  compass: Compass,
  mountain: Mountain,
  leaf: Leaf,
  tree: TreePine,
  sun: Sun,
  cloud: Cloud,
  camera: Camera,
  clapperboard: Clapperboard,
  image: Image,
  mic: Mic,
  headphones: Headphones,
  gamepad: Gamepad2,
  dice: Dices,
  monitor: Monitor,
  smartphone: Smartphone,
  cpu: Cpu,
  server: Server,
  database: Database,
  bot: Bot,
  bug: Bug,
  shield: Shield,
  lock: Lock,
  mail: Mail,
  message: MessageCircle,
  phone: Phone,
  megaphone: Megaphone,
  users: Users,
  calendar: Calendar,
  clock: Clock,
  bell: Bell,
  newspaper: Newspaper,
  languages: Languages,
  calculator: Calculator,
  wallet: Wallet,
  'piggy-bank': PiggyBank,
  hammer: Hammer,
  scissors: Scissors,
  ruler: Ruler,
  microscope: Microscope,
  atom: Atom,
  pill: Pill,
  coffee: Coffee,
  utensils: Utensils,
  shirt: Shirt,
  cat: Cat,
};

/** The default folder of an expanded project. */
export { default as FolderOpen } from '@lucide/svelte/icons/folder-open';
