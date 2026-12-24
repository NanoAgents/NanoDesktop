/**
 * Cloud pipelines in the main window (`app/cloud/CloudGraphs.svelte`), and
 * the shared graph editor and run view it mounts (`shared/graph/`), which
 * until now only the web bundle translated (`packages/nano-ui/src/locale.ts`).
 *
 * Spread FIRST in `featureRu`: an existing translation of the same English
 * text keeps its wording. Keys that `legacyRu` or `ruCatalog`'s location copy
 * already translate are deliberately absent (they are looked up after
 * `featureRu`, so a copy here would change their wording elsewhere).
 */
export const cloudGraphsRu: Readonly<Record<string, string>> = {
  // ---- the pipelines screen ----------------------------------------------------
  'Cloud pipelines': 'Облачные конвейеры',
  'Company workspace {0}. Your pipelines here are company work; they run on the Nano server, not on this computer.':
    'Рабочее пространство компании «{0}». Конвейеры здесь — рабочие; они выполняются на сервере Нано, а не на этом компьютере.',
  'Company workspace. Your pipelines here are company work; they run on the Nano server, not on this computer.':
    'Рабочее пространство компании. Конвейеры здесь — рабочие; они выполняются на сервере Нано, а не на этом компьютере.',
  'Workspace {0}. These pipelines run on the Nano server, not on this computer.':
    'Рабочее пространство «{0}». Эти конвейеры выполняются на сервере Нано, а не на этом компьютере.',
  'These pipelines run on the Nano server, not on this computer.': 'Эти конвейеры выполняются на сервере Нано, а не на этом компьютере.',
  'The account, workspace or profile changed. Unsaved pipeline changes of the previous one were closed and not carried over.':
    'Аккаунт, рабочее пространство или профиль изменились. Несохранённые правки конвейера прежнего профиля закрыты и не перенесены.',
  'The account, workspace or profile changed. A request of the previous one was not confirmed; check its runs there.':
    'Аккаунт, рабочее пространство или профиль изменились. Запрос прежнего профиля не был подтверждён; проверьте его запуски там.',
  'Pipelines cannot run in this workspace now. You can still edit and save them.':
    'Сейчас конвейеры нельзя запускать в этом пространстве. Редактировать и сохранять их можно.',
  'Hide notice': 'Скрыть сообщение',
  'Unconfirmed start': 'Неподтверждённый запуск',
  'The start of “{0}” is not confirmed. Check the run before starting again.':
    'Запуск «{0}» не подтверждён. Проверьте запуск, прежде чем запускать снова.',
  'Check the run': 'Проверить запуск',
  'Send the same start again': 'Отправить тот же запуск ещё раз',
  'Forget this start…': 'Забыть этот запуск…',
  'Confirm forget': 'Подтверждение',
  'Forget this start here? If it reached Nano Cloud, the run continues there.':
    'Забыть этот запуск в приложении Нано? Если он дошёл до облака Нано, он продолжится там.',
  'Keep the start': 'Не забывать',
  'Forget the start': 'Забыть',
  'Runs in Nano Cloud': 'Запуски в облаке Нано',
  'Start in cloud…': 'Запустить в облаке…',
  'Starts saved version {0} on the Nano server after you confirm. It may use credits or company usage.':
    'Запускает сохранённую версию {0} на сервере Нано после вашего подтверждения. Запуск может расходовать кредиты или лимиты компании.',
  'Save the pipeline to see its runs.': 'Сохраните конвейер, чтобы увидеть его запуски.',
  'Loading runs…': 'Загрузка запусков…',
  'No runs of this pipeline yet.': 'У этого конвейера пока нет запусков.',
  'Refresh run': 'Обновить запуск',
  'Selected run': 'Выбранный запуск',
  'Steps of this run': 'Шаги запуска',
  'The step changed. Refresh the run.': 'Шаг изменился. Обновите запуск.',
  'This run waits for a decision or a step retry. Decisions, retries and schedules are made in the Nano Cloud window.':
    'Запуск ждёт решения или повтора шага. Решения, повторы и расписания выполняются в окне облака Нано.',
  'This run waits for a decision or a step retry. Decisions and retries are made in the Nano Cloud window.':
    'Запуск ждёт решения или повтора шага. Решения и повторы выполняются в окне облака Нано.',
  'Decisions, step retries and schedules are made in the Nano Cloud window.': 'Решения, повторы шагов и расписания выполняются в окне облака Нано.',
  'Decisions and step retries are made in the Nano Cloud window.': 'Решения и повторы шагов выполняются в окне облака Нано.',
  'Loading cloud pipelines…': 'Загрузка облачных конвейеров…',
  'Save your pipeline changes before leaving?': 'Сохранить правки конвейера перед уходом?',
  'The changes are saved to Nano Cloud as a new version. Nothing is started.': 'Правки сохранятся в облаке Нано новой версией. Ничего не запустится.',
  'Open cloud pipelines here': 'Открыть облачные конвейеры здесь',
  'Open this pipeline': 'Открыть этот конвейер',

  // ---- the owner's notices (app/cloud/cloudGraphState.svelte.ts, cloudGraphPersistence.ts) ----
  'Nano Cloud accepted the start of “{0}”.': 'Облако Нано приняло запуск «{0}».',
  'Nano Cloud confirmed the earlier start.': 'Облако Нано подтвердило ранее отправленный запуск.',
  'A start is not confirmed yet. Check it or forget it before starting again.': 'Запуск ещё не подтверждён. Проверьте или забудьте его, прежде чем запускать снова.',
  'Nano Cloud did not confirm the start. Check the run: sending the same start again never runs it twice.':
    'Облако Нано не подтвердило запуск. Проверьте его: повторная отправка того же запуска не запустит конвейер дважды.',
  'Nano Cloud refused to start this pipeline. Nothing was started.': 'Облако Нано отказалось запускать конвейер. Ничего не запущено.',
  'Nano Cloud did not start this pipeline because it changed. Reload it and try again.': 'Облако Нано не запустило конвейер: он изменился. Загрузите его заново и повторите.',
  'This retry was refused. Whether the first attempt arrived is still unknown.': 'Повтор отклонён. Дошла ли первая попытка, по-прежнему неизвестно.',
  'Nano Cloud has no run of this start yet. If it does not appear, you can forget the start.':
    'В облаке Нано пока нет запуска с этим кодом. Если он не появится, запуск можно забыть.',
  'Forgotten here. If the request reached Nano Cloud, its effect remains.': 'Забыто в приложении Нано. Если запрос дошёл до облака Нано, его действие сохраняется.',
  'Nano Cloud accepted the stop.': 'Облако Нано приняло остановку.',
  'Nano Cloud did not stop this run.': 'Облако Нано не остановило запуск.',
  'Nano Cloud did not confirm the stop. Refresh the run; stopping again sends the same request.':
    'Облако Нано не подтвердило остановку. Обновите запуск; повторная остановка отправит тот же запрос.',
  'This run is no longer available.': 'Этот запуск больше недоступен.',
  'The saved version changed. Reload it and try again.': 'Сохранённая версия изменилась. Загрузите её заново и повторите.',
  'Save your changes first. A run uses only the saved version.': 'Сначала сохраните правки. Запуск использует только сохранённую версию.',
  'The cloud location changed. Nothing from the previous location was applied.': 'Облачное место работы изменилось. Ответы прежнего места не применены.',
  'Nano Cloud did not confirm the save. Your draft is still open; Save again to send the same change.':
    'Облако Нано не подтвердило сохранение. Черновик открыт; нажмите «Сохранить», чтобы отправить те же правки ещё раз.',
  'Nano Cloud refused this pipeline document. Nothing was saved.': 'Облако Нано отклонило документ конвейера. Ничего не сохранено.',
  'This pipeline has an unsupported contract. Nothing was saved.': 'Формат конвейера не поддерживается. Ничего не сохранено.',

  // ---- refusals of the graphs family (host-api/nanoCloudGraphsPort.ts) not translated elsewhere ----
  'Your Nano account or workspace changed. Open the cloud pipelines again to continue.':
    'Аккаунт Нано или рабочее пространство изменились. Откройте облачные конвейеры снова.',
  'Sign in again to let Nano Desktop use your cloud pipelines.': 'Войдите снова, чтобы открыть облачные конвейеры в приложении Нано.',
  'Cloud pipelines are not available in this workspace.': 'Облачные конвейеры недоступны в этом рабочем пространстве.',
  'This Nano server does not support cloud pipelines in Nano Desktop yet.': 'Этот сервер Нано пока не поддерживает облачные конвейеры в приложении Нано.',
  'Cloud pipelines are not available here.': 'Облачные конвейеры здесь недоступны.',
  'This answer belongs to an account or workspace that is no longer open.':
    'Этот ответ относится к аккаунту или рабочему пространству, которые уже закрыты.',

  // ---- the shared run view (shared/graph/GraphExecution.svelte, cloudExecution.ts) ----
  'Cloud execution': 'Выполнение в облаке',
  'Connection lost. Refresh the run after reconnecting.': 'Связь прервалась. Обновите запуск после восстановления соединения.',
  'Check in cloud': 'Проверить в облаке',
  'Checks saved version {0} without starting it.': 'Проверка сохранённой версии {0} без запуска.',
  'Save the draft before checking it.': 'Сохраните черновик перед проверкой.',
  'Available for new runs': 'Доступно для новых запусков',
  'Step types': 'Типы шагов',
  'Team actions': 'Действия с командой',
  'Model without tools': 'Модель без инструментов',
  'Nested pipeline': 'Вложенный конвейер',
  'View the team': 'Просмотр состава',
  'Start a helper': 'Запуск помощника',
  'None': 'Нет',
  'Check passed. The pipeline has not started.': 'Проверка пройдена. Конвейер не запущен.',
  'Run of version {0}': 'Запуск версии {0}',
  'Level {0} · Version {1}': 'Уровень {0} · Версия {1}',
  'Confirm stop': 'Подтвердить остановку',
  'Stop this run and its nested runs? Completed steps will remain in history.': 'Остановить этот запуск вместе со всеми вложенными? Выполненные шаги останутся в истории.',
  'Stop requested. Waiting for confirmation.': 'Остановка запрошена. Ждём подтверждения.',
  'Refresh nested run': 'Обновить вложенный запуск',
  'View nested run': 'Открыть вложенный запуск',
  'View result': 'Открыть результат',
  'Step result': 'Результат шага',
  'Result source': 'Источник результата',
  'Run ID': 'Код запуска',
  'Version {0}': 'Версия {0}',
  'Step': 'Шаг',
  'Outcome unknown': 'Исход неизвестен',
  'Attempts are not recorded in this space.': 'Учёт попыток в этом пространстве не ведётся.',
  'Attempt records for this run are incomplete, so totals are hidden.': 'Учёт попыток этого запуска неполный, итоги не показаны.',
  'No attempts yet.': 'Попыток пока не было.',
  'Attempts: {0}': 'Попыток: {0}',
  'tokens: input {0}, output {1}': 'токены: вход {0}, выход {1}',
  'no data': 'нет данных',
  'without a token report: {0}': 'без отчёта о токенах: {0}',
  'without a confirmed price: {0}': 'без подтверждённой цены: {0}',
  'Cost not confirmed.': 'Стоимость не подтверждена.',
  'confirmed credits: {0}': 'подтверждено, кредиты: {0}',
  'The cloud did not confirm the action. Refresh the run before trying again.': 'Облако не подтвердило действие. Обновите запуск перед повтором.',
  'Your organization does not allow this model or provider. Choose an approved route.': 'Организация запрещает эту модель или поставщика. Выберите разрешённый маршрут.',
  'Your organization requires a route that records usage. Choose a metered route.': 'Организация требует учитывать расход. Выберите маршрут с учётом расхода.',
  'A nested pipeline calls itself, directly or indirectly. Remove the circular link.': 'Вложенный конвейер вызывает сам себя напрямую или через другие конвейеры. Удалите циклическую связь.',
  'The nesting exceeds the cloud limit. Reduce the number of levels.': 'Глубина вложенности превышает ограничение облака. Сократите число уровней.',
  'A linked pipeline is missing or unavailable to this account.': 'Связанный конвейер удалён или недоступен этому аккаунту.',
  'A step uses a profile that cannot run in the cloud.': 'Профиль шага недоступен для запуска в облаке.',
  'The selected model is unavailable to this account.': 'Выбранная модель недоступна этому аккаунту.',
  'The cloud cannot run this type of step.': 'Облако не поддерживает этот тип шага.',
  'A required capability is missing.': 'Отсутствует необходимая возможность.',
  'The cloud cannot provide a required capability.': 'В облаке недоступна необходимая возможность.',
  'This delegation is not permitted.': 'Передача задачи этому агенту запрещена.',
  'The saved version changed. Reload it and check again.': 'Сохранённая версия изменилась. Загрузите её и повторите проверку.',
  'The step changed. Refresh the nested run.': 'Шаг изменился. Обновите вложенный запуск.',
  'The cloud worker is unavailable.': 'Исполнитель в облаке недоступен.',
  'The cloud runtime is unavailable.': 'Среда выполнения в облаке недоступна.',
  'The required execution version is unavailable.': 'Нужная версия среды выполнения недоступна.',
  'This server does not support the cloud check.': 'Этот сервер не поддерживает проверку в облаке.',
  'The result is no longer available.': 'Результат больше недоступен.',
  'Resolve the issues before starting.': 'Устраните ошибки перед запуском.',
  'The cloud could not confirm this operation.': 'Облако не подтвердило операцию.',

  // ---- the shared editor (shared/graph/GraphEditor.svelte, portableGraphDraft.svelte.ts) ----
  'Saved pipelines': 'Сохранённые конвейеры',
  'New': 'Создать',
  'Reload': 'Загрузить заново',
  'Import': 'Импорт',
  'Export': 'Экспорт',
  'Execution target': 'Место выполнения',
  'Configured harness: {0}': 'Настроенная программа агента: {0}',
  'Nano Cloud is unavailable. Imported settings are kept for Desktop.': 'Облако Нано недоступно. Импортированные настройки сохранены для приложения Нано.',
  'Replace native settings': 'Замена собственных настроек',
  'Use Nano Cloud for this step?': 'Выполнять этот шаг в облаке Нано?',
  'The following native settings will be replaced. The step name, instructions and task stay unchanged.':
    'Следующие собственные настройки будут заменены. Название шага, инструкции и задача останутся прежними.',
  'New profile: Nano Cloud, model {0}, native permissions from the server profile. This is not a read-only or isolated execution mode.':
    'Новый профиль: облако Нано, модель {0}, разрешения серверного профиля. Это не режим только для чтения и не изолированная среда.',
  'Replace with Nano Cloud settings': 'Заменить настройками облака Нано',
  'Keep current settings': 'Оставить текущие настройки',
  'The step or cloud capabilities changed. Choose the target again.': 'Шаг или доступные облачные возможности изменились. Выберите место выполнения заново.',
  'Permission mode': 'Режим разрешений',
  'Network access': 'Доступ к сети',
  'Base instructions': 'Базовые инструкции',
  'Configured': 'Задано',
  'Resource rules': 'Правила ресурсов',
  'Delegation permissions': 'Разрешения делегирования',
  'Draft editor. Saving and importing do not start agents or grant access to this computer.':
    'Редактор черновиков. Сохранение и импорт не запускают агентов и не дают доступа к этому компьютеру.',
  'Save your changes before leaving this draft?': 'Сохранить правки перед переходом к другому черновику?',
  'Keep as a new draft': 'Оставить как новый черновик',
  'Import a system file': 'Импортировать файл системы',
  'Delete selection': 'Удалить выбранное',
  'Model availability and execution are checked by the destination host.': 'Доступность модели и выполнение проверяются там, где выполняется шаг.',
  'All step settings are preserved in the portable document below.': 'Все настройки шага сохранены в переносимом документе ниже.',
  'Select a step to edit it.': 'Выберите шаг для редактирования.',
  'Choose a step': 'Выберите шаг',
  'Choose a route': 'Выберите маршрут',
  'Portable document': 'Переносимый документ',
  'Portable system JSON': 'JSON переносимой системы',
  'Edit advanced settings here. Invalid or unsupported fields leave the current draft unchanged.':
    'Здесь можно изменить расширенные настройки. Некорректные или неподдерживаемые поля не изменят текущий черновик.',
  'Apply document': 'Применить документ',
  'Discard document edits': 'Отменить правки документа',
  'Apply or discard the document edits to continue editing the graph.': 'Примените или отмените правки документа, чтобы продолжить редактирование графа.',
  'Could not load saved pipelines.': 'Не удалось загрузить сохранённые конвейеры.',
  'The saved pipeline has an unsupported contract.': 'Формат сохранённого конвейера не поддерживается.',
  'The saved pipeline is no longer available.': 'Сохранённый конвейер больше недоступен.',
  'Could not load the pipeline.': 'Не удалось загрузить конвейер.',
  'Imported as a new draft.': 'Импортировано как новый черновик.',
  'Could not apply the document.': 'Не удалось применить документ.',
  'Could not validate the pipeline.': 'Не удалось проверить конвейер.',
  'This pipeline changed elsewhere. Reload it or save your changes as a new draft.': 'Конвейер изменён в другом месте. Загрузите его заново или оставьте правки новым черновиком.',
  'The server returned a different pipeline. The local draft was kept.': 'Сервер вернул другой конвейер. Черновик на экране сохранён.',
  'Could not confirm the save. Your draft is still open.': 'Не удалось подтвердить сохранение. Черновик остаётся открытым.',
  'Pipeline saved.': 'Конвейер сохранён.',
  'Could not read the selected file.': 'Не удалось прочитать выбранный файл.',
  'Could not export the system.': 'Не удалось экспортировать систему.',
};
