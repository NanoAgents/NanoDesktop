import type { ProjectIcon } from './projectIcons';

export interface ProjectIconInfo {
  readonly id: string;
  /** English name: the label and the first thing a search matches. */
  readonly label: string;
  /** Search words in English and Russian. Data for the search, never shown. */
  readonly keywords: string;
}

const ICONS = [
  { id: 'folder', label: 'Folder', keywords: 'directory project папка каталог проект' },
  { id: 'money', label: 'Money', keywords: 'cash finance budget banknote деньги финансы бюджет наличные' },
  { id: 'book', label: 'Book', keywords: 'read docs library книга чтение документация библиотека' },
  { id: 'graduation-cap', label: 'Graduation cap', keywords: 'education study school university learning шапка выпускника учёба учеба школа университет обучение' },
  { id: 'pencil', label: 'Pencil', keywords: 'edit draw write карандаш правка рисовать' },
  { id: 'feather', label: 'Feather', keywords: 'quill write blog перо писать блог' },
  { id: 'braces', label: 'Braces', keywords: 'code json curly brackets {} скобки код' },
  { id: 'terminal', label: 'Terminal', keywords: 'shell console command cli терминал консоль командная строка' },
  { id: 'music', label: 'Music note', keywords: 'note song audio sound нота музыка песня звук' },
  { id: 'popcorn', label: 'Popcorn', keywords: 'movie film cinema snack попкорн кино фильм' },
  { id: 'tools', label: 'Tools', keywords: 'wrench repair settings fix инструменты гаечный ключ ремонт настройки' },
  { id: 'palette', label: 'Palette', keywords: 'art paint design colors палитра краски дизайн искусство' },
  { id: 'stethoscope', label: 'Stethoscope', keywords: 'medicine doctor health medical стетоскоп медицина врач здоровье' },
  { id: 'puzzle', label: 'Puzzle', keywords: 'piece plugin game пазл головоломка плагин' },
  { id: 'lotus', label: 'Lotus', keywords: 'flower yoga calm zen wellness лотос цветок йога' },
  { id: 'briefcase', label: 'Briefcase', keywords: 'portfolio work business job портфель работа бизнес' },
  { id: 'chart', label: 'Chart', keywords: 'graph analytics growth statistics report график диаграмма аналитика рост статистика отчёт отчет' },
  { id: 'weight', label: 'Weight', keywords: 'kettlebell heavy гиря вес' },
  { id: 'dumbbell', label: 'Dumbbell', keywords: 'gym fitness sport workout гантель спорт зал фитнес тренировка' },
  { id: 'document', label: 'Document', keywords: 'file text page paper notes документ файл текст страница заметки' },
  { id: 'scales', label: 'Scales', keywords: 'balance law justice legal весы закон право юрист' },
  { id: 'globe', label: 'Globe', keywords: 'world web internet earth site глобус мир сайт интернет земля' },
  { id: 'plane', label: 'Airplane', keywords: 'flight travel trip самолёт самолет полёт полет путешествие поездка' },
  { id: 'key', label: 'Access key', keywords: 'password access secret security ключ пароль доступ секрет' },
  { id: 'paw', label: 'Paw', keywords: 'pet animal dog cat лапа питомец животное собака кошка' },
  { id: 'flask', label: 'Flask', keywords: 'science lab chemistry experiment колба наука лаборатория химия эксперимент' },
  { id: 'brain', label: 'Brain', keywords: 'mind ai think idea мозг разум ум ии мысль идея' },
  { id: 'heart', label: 'Heart', keywords: 'love like favorite сердце любовь избранное' },
  { id: 'gift', label: 'Gift', keywords: 'present birthday подарок праздник' },
  { id: 'rocket', label: 'Rocket', keywords: 'launch startup space ракета запуск стартап космос' },
  { id: 'lightbulb', label: 'Lightbulb', keywords: 'idea light innovation лампочка идея свет' },
  { id: 'target', label: 'Target', keywords: 'goal aim focus мишень цель фокус' },
  { id: 'star', label: 'Star', keywords: 'favorite rating звезда избранное рейтинг' },
  { id: 'flame', label: 'Flame', keywords: 'fire hot trend огонь пламя тренд' },
  { id: 'zap', label: 'Lightning', keywords: 'bolt energy power fast молния энергия электричество' },
  { id: 'flag', label: 'Flag', keywords: 'milestone goal флаг веха' },
  { id: 'trophy', label: 'Trophy', keywords: 'award winner competition кубок награда победа соревнование' },
  { id: 'crown', label: 'Crown', keywords: 'king premium vip корона премиум' },
  { id: 'gem', label: 'Gem', keywords: 'diamond jewel luxury кристалл бриллиант драгоценность украшения' },
  { id: 'house', label: 'House', keywords: 'home realty дом жильё жилье недвижимость' },
  { id: 'building', label: 'Building', keywords: 'company office corporation здание компания офис организация' },
  { id: 'landmark', label: 'Bank', keywords: 'government museum finance банк государство музей' },
  { id: 'store', label: 'Store', keywords: 'shop market retail магазин лавка торговля' },
  { id: 'shopping-cart', label: 'Shopping cart', keywords: 'buy ecommerce order корзина покупки заказ' },
  { id: 'shopping-bag', label: 'Shopping bag', keywords: 'purchase sale сумка покупки продажи' },
  { id: 'package', label: 'Box', keywords: 'delivery parcel product npm коробка посылка доставка товар пакет' },
  { id: 'truck', label: 'Truck', keywords: 'logistics delivery shipping грузовик логистика перевозки' },
  { id: 'car', label: 'Car', keywords: 'auto vehicle drive машина авто автомобиль такси' },
  { id: 'bike', label: 'Bicycle', keywords: 'cycling ride велосипед прогулка' },
  { id: 'ship', label: 'Ship', keywords: 'boat sea marine корабль лодка море' },
  { id: 'map-pin', label: 'Map pin', keywords: 'location place address geo карта место адрес локация гео' },
  { id: 'compass', label: 'Compass', keywords: 'navigation explore direction компас навигация направление' },
  { id: 'mountain', label: 'Mountain', keywords: 'hiking outdoor peak гора поход вершина' },
  { id: 'leaf', label: 'Leaf', keywords: 'eco nature plant green лист эко природа растение' },
  { id: 'tree', label: 'Tree', keywords: 'forest nature park дерево ель лес парк' },
  { id: 'sun', label: 'Sun', keywords: 'summer weather day солнце лето погода' },
  { id: 'cloud', label: 'Cloud', keywords: 'hosting weather sky облако хостинг небо' },
  { id: 'camera', label: 'Camera', keywords: 'photo photography камера фото фотография' },
  { id: 'clapperboard', label: 'Clapperboard', keywords: 'video production youtube хлопушка видео съёмка съемка' },
  { id: 'image', label: 'Image', keywords: 'picture gallery art картинка изображение галерея' },
  { id: 'mic', label: 'Microphone', keywords: 'podcast voice recording микрофон подкаст голос запись' },
  { id: 'headphones', label: 'Headphones', keywords: 'audio podcast support наушники аудио поддержка' },
  { id: 'gamepad', label: 'Gamepad', keywords: 'games gaming joystick геймпад игры джойстик' },
  { id: 'dice', label: 'Dice', keywords: 'random board game chance кубики кости настолки случай' },
  { id: 'monitor', label: 'Monitor', keywords: 'desktop screen computer монитор экран компьютер' },
  { id: 'smartphone', label: 'Smartphone', keywords: 'mobile app ios android смартфон мобильное приложение' },
  { id: 'cpu', label: 'Processor', keywords: 'chip hardware performance процессор чип железо' },
  { id: 'server', label: 'Server', keywords: 'backend hosting devops сервер бэкенд хостинг' },
  { id: 'database', label: 'Database', keywords: 'sql storage data база данных хранилище' },
  { id: 'bot', label: 'Robot', keywords: 'bot ai assistant agent робот бот ассистент агент' },
  { id: 'bug', label: 'Bug', keywords: 'debug issue testing жук баг ошибка тестирование' },
  { id: 'shield', label: 'Shield', keywords: 'protection safety guard щит защита безопасность' },
  { id: 'lock', label: 'Lock', keywords: 'private locked privacy замок закрытый приватность' },
  { id: 'mail', label: 'Mail', keywords: 'email letter newsletter почта письмо рассылка' },
  { id: 'message', label: 'Message', keywords: 'chat talk comment сообщение чат общение комментарий' },
  { id: 'phone', label: 'Phone', keywords: 'call contact телефон звонок связь' },
  { id: 'megaphone', label: 'Megaphone', keywords: 'marketing ads announcement promo мегафон маркетинг реклама объявление' },
  { id: 'users', label: 'People', keywords: 'team community clients люди команда сообщество клиенты' },
  { id: 'calendar', label: 'Calendar', keywords: 'schedule date plan events календарь расписание дата план события' },
  { id: 'clock', label: 'Clock', keywords: 'time timer deadline часы время таймер срок' },
  { id: 'bell', label: 'Bell', keywords: 'notification alert reminder колокольчик уведомление напоминание' },
  { id: 'newspaper', label: 'Newspaper', keywords: 'news media press газета новости сми пресса' },
  { id: 'languages', label: 'Languages', keywords: 'translation localization языки перевод локализация' },
  { id: 'calculator', label: 'Calculator', keywords: 'math accounting калькулятор математика бухгалтерия расчёт расчет' },
  { id: 'wallet', label: 'Wallet', keywords: 'payment spending кошелёк кошелек оплата расходы' },
  { id: 'piggy-bank', label: 'Piggy bank', keywords: 'savings копилка накопления сбережения' },
  { id: 'hammer', label: 'Hammer', keywords: 'build construction craft молоток стройка сборка' },
  { id: 'scissors', label: 'Scissors', keywords: 'cut barber salon ножницы стрижка салон барбер' },
  { id: 'ruler', label: 'Ruler', keywords: 'measure design engineering линейка измерение проектирование' },
  { id: 'microscope', label: 'Microscope', keywords: 'research biology микроскоп исследование биология' },
  { id: 'atom', label: 'Atom', keywords: 'physics react quantum атом физика' },
  { id: 'pill', label: 'Pill', keywords: 'pharmacy drug medicine таблетка аптека лекарства' },
  { id: 'coffee', label: 'Coffee', keywords: 'cup cafe break кофе чашка кафе кофейня' },
  { id: 'utensils', label: 'Cutlery', keywords: 'food restaurant kitchen recipe приборы еда ресторан кухня рецепты' },
  { id: 'shirt', label: 'Shirt', keywords: 'clothes fashion merch футболка одежда мода мерч' },
  { id: 'cat', label: 'Cat', keywords: 'kitten pet animal кот кошка котик' },
] as const satisfies readonly (ProjectIconInfo & { readonly id: ProjectIcon })[];

export const PROJECT_ICONS: readonly (ProjectIconInfo & { readonly id: ProjectIcon })[] = ICONS;

const fold = (text: string): string => text.toLowerCase().replaceAll('ё', 'е');

/** Icons whose name or search words contain every word typed; all of them for an empty query. */
export function searchProjectIcons(query: string): readonly (ProjectIconInfo & { readonly id: ProjectIcon })[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return PROJECT_ICONS;
  return PROJECT_ICONS.filter((icon) => {
    const text = fold(`${icon.label} ${icon.id} ${icon.keywords}`);
    return words.every((word) => text.includes(word));
  });
}
