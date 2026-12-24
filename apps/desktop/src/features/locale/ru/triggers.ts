/** Russian UI copy for triggers, tray and autostart. Keys are the English source strings. */
export const triggersRu: Readonly<Record<string, string>> = {
  // Automation cadence and previews
  'When {0} succeeds': 'Когда «{0}» завершится успешно',
  'When {0} fails': 'Когда «{0}» завершится с ошибкой',
  'When {0} is stopped': 'Когда «{0}» будет остановлен',
  'When {0} succeeds or fails': 'Когда «{0}» завершится успешно или с ошибкой',
  'When {0} succeeds or is stopped': 'Когда «{0}» завершится успешно или будет остановлен',
  'When {0} fails or is stopped': 'Когда «{0}» завершится с ошибкой или будет остановлен',
  'When {0} finishes': 'Когда «{0}» завершится',
  'When files change': 'Когда меняются файлы',
  'When {0} and {1} more change': 'Когда меняются {0} и ещё {1}',
  'When {0} changes': 'Когда меняется {0}',
  '{0}, Nano Desktop starts {1}.': '{0}, приложение Нано запустит «{1}».',
  'Nano Desktop starts {0} {1} s after matching files stop changing.': 'Приложение Нано запустит «{0}» через {1} с после того, как подходящие файлы перестанут меняться.',
  'Skipped: Nano Desktop was closed or paused': 'Пропущено: приложение Нано было закрыто или на паузе',
  'Skipped: too many chained automations': 'Пропущено: слишком длинная цепочка автоматизаций',
  'Skipped: ran moments ago': 'Пропущено: запуск был только что',
  'Skipped: automations paused': 'Пропущено: автоматизации на паузе',

  // File patterns
  'Enter a pattern.': 'Введите шаблон.',
  'Keep each pattern under 256 characters.': 'Шаблон должен быть короче 256 символов.',
  'Patterns cannot contain control characters.': 'Шаблоны не могут содержать управляющие символы.',
  'Use / between folders.': 'Разделяйте папки символом /.',
  'Use a path inside the project folder, without a drive, / or ~ at the start.': 'Укажите путь внутри папки проекта — без диска, / или ~ в начале.',
  'Remove ./ and ../ from the pattern.': 'Уберите ./ и ../ из шаблона.',
  'Remove the empty folder name (//).': 'Уберите пустое имя папки (//).',
  'Use ** as a whole folder name, as in src/**/*.ts.': 'Используйте ** как отдельное имя папки, например src/**/*.ts.',
  'Close each [ ] character class and keep it non-empty.': 'Закройте каждый класс символов [ ] и не оставляйте его пустым.',
  'Use {a,b} with at least two non-empty choices, without nesting or /.': 'Используйте {a,b} минимум с двумя непустыми вариантами, без вложенности и /.',
  'Add at least one file pattern.': 'Добавьте хотя бы один шаблон файлов.',
  'Use at most {0} patterns in each list.': 'Не больше {0} шаблонов в каждом списке.',
  'Pattern “{0}”: {1}': 'Шаблон «{0}»: {1}',
  'Choose the pipeline to wait for.': 'Выберите конвейер, завершения которого ждать.',
  'Choose at least one result.': 'Выберите хотя бы один результат.',
  'Wait between {0} and {1} seconds.': 'Ожидание — от {0} до {1} секунд.',

  // Automations list
  'Pause all': 'Приостановить все',
  'All automations are paused.': 'Все автоматизации на паузе.',
  'Resume automations': 'Возобновить автоматизации',
  'Watching project files': 'Следит за файлами проекта',
  'Waiting for {0} to finish': 'Ждёт завершения «{0}»',

  // Automation dialog
  'Pipeline to run': 'Какой конвейер запускать',
  'On a schedule': 'По расписанию',
  'After an event': 'После события',
  Event: 'Событие',
  'When a pipeline finishes': 'Когда конвейер завершится',
  'Pipeline to wait for': 'Какого конвейера ждать',
  'Start when that pipeline': 'Запускать, когда этот конвейер',
  Succeeds: 'завершится успешно',
  Fails: 'завершится с ошибкой',
  'Is stopped': 'будет остановлен',
  'Each run starts the next one, up to 3 automatic runs in a row.': 'Каждый запуск запускает следующий, но не более 3 автоматических запусков подряд.',
  'Files to watch': 'За какими файлами следить',
  Ignore: 'Не учитывать',
  'Wait until files are quiet for': 'Ждать, пока файлы не меняются',
  seconds: 'секунд',
  'If Nano Desktop was closed or paused at that time': 'Если приложение Нано было закрыто или на паузе в это время',
  'the pipeline': 'конвейер',
  'Board card': 'Карточка на доске',
  'Board card for {0}': 'Карточка на доске для {0}',
  'No board card (ordinary schedule)': 'Без карточки на доске (обычное расписание)',
  'Saved target {0} (unavailable)': 'Сохранённый участник {0} (недоступен)',
  'Selected target {0} (unavailable)': 'Выбранный участник {0} (недоступен)',
  'Saved target {0} has changed or is no longer available for this pipeline. Choose a teammate or no board card.':
    'Сохранённый участник {0} изменился или больше не подходит для этого конвейера. Выберите участника заново или вариант без карточки на доске.',
  'Saved board target has changed or is no longer available. Choose a teammate or no board card.':
    'Сохранённый участник для карточки на доске изменился или больше недоступен. Выберите участника или вариант без карточки на доске.',
  'Selected target {0} is no longer available. Choose a teammate or no board card.':
    'Выбранный участник {0} больше недоступен. Выберите другого участника или вариант без карточки на доске.',
  'Choose an available board teammate or no board card.':
    'Выберите доступного участника для карточки на доске или вариант без карточки на доске.',
  'On time or event, Nano Desktop creates a tracked board card for {0}. Only the run’s orchestrator can use the teammate’s board capabilities. Child teammates must be set to start when assigned. The run starts only if the project board is enabled in automatic mode; ordinary schedules work as before.':
    'При запуске по расписанию или событию приложение Нано создаёт отслеживаемую карточку на доске проекта для {0}. Использовать возможности участника на доске может только координатор запуска. Для дочерних участников включите запуск при назначении. Запуск начнётся, только если доска проекта включена в автоматическом режиме; обычные расписания работают как раньше.',
  'No teammate runs this pipeline with board read, create and assign permissions. Enable them on the Team screen.':
    'Ни один участник этого конвейера не имеет прав читать, создавать и назначать карточки. Включите эти права на экране «Команда».',
  'Board-linked automations always skip a run while the previous run is still working.':
    'Автоматизации с карточкой на доске всегда пропускают запуск, пока идёт предыдущий.',

  // Run trigger label
  'Started by {0}': 'Запущено автоматизацией «{0}»',
  'Started by {0} after run': 'Запущено автоматизацией «{0}» после запуска',
  'Open run {0}': 'Открыть запуск {0}',
  'Started by {0} when files changed': 'Запущено автоматизацией «{0}» после изменения файлов',
  'chained run {0} of {1}': 'звено цепочки {0} из {1}',
  'Started from a chat': 'Запущено из чата',

  // Run a pipeline from a chat
  'Run a saved pipeline of this project': 'Запустить сохранённый конвейер этого проекта',
  'Run pipeline…': 'Запустить конвейер…',
  'Run a pipeline': 'Запустить конвейер',
  'Open a chat in a project first, then run one of its pipelines.': 'Сначала откройте чат в проекте, затем запустите один из его конвейеров.',
  'This project folder is missing.': 'Папка этого проекта не найдена.',
  'Trust this folder from the sidebar to run its pipelines.': 'Отметьте папку как доверенную в боковой панели, чтобы запускать её конвейеры.',
  'Run started: {0}': 'Запуск начат: {0}',
  'This project has no saved pipelines yet. Build one in Pipelines first.':
    'В этом проекте пока нет сохранённых конвейеров. Сначала создайте конвейер в разделе «Конвейеры».',
  'Saved pipelines': 'Сохранённые конвейеры',
  'Next…': 'Далее…',
  'This pipeline is no longer saved. Choose another one.': 'Этот конвейер больше не сохранён. Выберите другой.',

  // Background mode
  Background: 'Фоновый режим',
  'Safe mode keeps background settings read-only.': 'В безопасном режиме настройки фонового режима доступны только для чтения.',
  'Keep running in the tray when the window is closed': 'Оставаться в трее после закрытия окна',
  'Start Nano Desktop when I sign in to Windows': 'Запускать приложение Нано при входе в Windows',
  'Start Nano Desktop when I sign in': 'Запускать приложение Нано при входе в систему',
  'Not available in this build.': 'Недоступно в этой сборке.',
  'Pause all automations': 'Приостановить все автоматизации',
  'This change could not be applied. Nothing was changed.': 'Не удалось применить изменение. Ничего не изменено.',
  'This option is not available on this computer right now.': 'Сейчас этот параметр недоступен на этом компьютере.',
  'The setting could not be saved. Nothing was changed.': 'Не удалось сохранить настройку. Ничего не изменено.',
  'The setting could not be changed. Nothing was changed.': 'Не удалось изменить настройку. Ничего не изменено.',

  // Tray menu
  'Open Nano Desktop': 'Открыть Нано',
  'Quit Nano Desktop': 'Выйти из Нано',
  'Nano Desktop (automations paused)': 'Нано для компьютера (автоматизации на паузе)',
};
