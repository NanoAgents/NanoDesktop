/** User-facing business controls. The account and provider keys remain protocol values. */
export const nanoBusinessRu: Readonly<Record<string, string>> = {
  'Requests': 'Запросы',
  'Local subscription counters': 'Счётчики личных подписок',
  'Refresh preview': 'Обновить показания',
  'Your employee number, source and connection date are visible when you opt in. Share only the previewed reading or its unavailable status and the update time.':
    'После подключения компания увидит ваш номер, источник и дату подключения. Вы сами решаете, передать ли показание или отметку об отсутствии данных и время обновления.',
  'Counts new local turns with receipts while enabled in this app session. Closing the app stops counting and drops unsent changes. No chat or sign-in data is shared.':
    'Учитываются новые локальные запросы с данными о расходе. При закрытии приложения подсчёт остановится, несохранённые показания исчезнут. Тексты и данные входа не передаются.',
  'Stop and remove snapshot': 'Отключить и удалить показание',
  'Start counting locally': 'Начать подсчёт на устройстве',
  'Connected': 'Подключено',
  'Last shared': 'Передано',
  'Remaining': 'Остаток',
  'Expires': 'Действует до',
  'Reading to share': 'К отправке',
  'Share unavailable status': 'Сообщить об отсутствии данных',
  'Share this reading': 'Передать показание',
  'The company has paused this source. You can still withdraw consent.':
    'Компания приостановила приём показаний. Согласие можно отозвать.',
  'The change is unconfirmed. Refresh the preview and check the source.':
    'Изменение не подтверждено. Обновите показания и проверьте источник.',
  'Codex usage limit': 'Лимит Codex',
  'Allow manual sharing': 'Разрешить передачу вручную',
  'Withdraw consent and remove value': 'Отозвать согласие и удалить значение',
  'Shows how much of the current Codex usage limit your whole Codex account has used: every device and app signed in to it, not only this app. Codex is asked only when you press Read, through a Codex chat already open here.':
    'Показывает, какая часть текущего лимита Codex израсходована на всём вашем аккаунте Codex: на всех устройствах и в приложениях с этим входом, а не только здесь. Codex спрашивается только по кнопке «Прочитать» и только через уже открытый здесь чат Codex.',
  'If you allow sharing, the company sees your employee number, this source and the connection date. A value is sent only when you press Share: the percent, when the limit renews and when it was read.':
    'Если разрешить передачу, компания увидит ваш номер, этот источник и дату подключения. Значение уходит только по кнопке «Передать»: процент, время обновления лимита и время чтения.',
  'Read from Codex': 'Прочитать из Codex',
  'Share this value': 'Передать это значение',
  'Used {0}% of the account limit': 'Израсходовано {0}% лимита аккаунта',
  'Left {0}%': 'Осталось {0}%',
  'Limit renews {0}': 'Лимит обновится {0}',
  'Limit renewed {0}, no newer value shared': 'Лимит обновился {0}, новое значение не передано',
  'This limit period has ended. Read again.': 'Этот период лимита закончился. Прочитайте снова.',
  'Codex did not report when the limit renews': 'Codex не сообщил, когда обновится лимит',
  'Read at {0}': 'Прочитано {0}',
  'Open a Codex chat in this app, then read again.': 'Откройте чат Codex в этом приложении и прочитайте снова.',
  'Codex chats open here use different Codex sign-ins. Keep chats of one sign-in open, then read again.':
    'Открытые здесь чаты Codex используют разные входы в Codex. Оставьте открытыми чаты одного входа и прочитайте снова.',
  'Codex here is not signed in with a ChatGPT plan.': 'Codex здесь вошёл не через подписку ChatGPT.',
  'Codex did not report a usage limit for this account.': 'Codex не сообщил лимит для этого аккаунта.',
  'This Codex version does not report the limit in a form this app supports.':
    'Эта версия Codex сообщает лимит в виде, который приложение не поддерживает.',
  'Codex could not read the limit right now.': 'Codex сейчас не смог прочитать лимит.',
  'The Codex sign-in changed while reading. Read again.': 'Во время чтения сменился вход в Codex. Прочитайте снова.',
  'Codex reported a limit period that has already ended. Read again later.':
    'Codex сообщил уже закончившийся период лимита. Прочитайте позже.',
  'Could not read. Check your Nano account and try again.':
    'Прочитать не удалось. Проверьте вход в Нано и попробуйте снова.',
  'Sending was not confirmed. Read the value again before sharing.':
    'Отправка не подтверждена. Прочитайте значение заново перед передачей.',
  'Personal practice': 'Личная практика',
  'One work request': 'Разовый рабочий запрос',
  'Collapse': 'Свернуть',
  'Unknown': 'Нет данных',
  'Paid by {0}': 'Платит {0}',
  'My balance · {0} of {1} credits': 'Мой остаток · {0} из {1} кредитов',
  'Across all company workspaces, including practice. Until {0}.':
    'Во всех пространствах компании, включая практику. До {0}.',
  'Who receives the text': 'Кому поступит текст',
  'Gateway': 'Шлюз',
  'Model provider': 'Поставщик модели',
  'Fast mode sends only this text. Files, chat history and personal notes stay out.':
    'В быстром режиме уйдёт только этот текст. Файлы, переписка и личные заметки останутся на устройстве.',
  'Check against subtitles': 'Сверка по субтитрам',
  'Close subtitle review': 'Закрыть сверку',
  'Document tasks': 'Задания для документов',
  'Hide tasks': 'Скрыть задания',
  'Document task': 'Задание для документа',
  'Choose a task': 'Выберите задание',
  'Insert before my text': 'Вставить перед текстом',
  'The request exceeds the size limit. Shorten the text and try again.':
    'Запрос превышает допустимый размер. Сократите текст и попробуйте снова.',
  'Paste only text you may share with the listed recipients. Remove secrets and unnecessary personal data. Check the result against the original before using it.':
    'Вставьте только текст, который можно передать указанным получателям. Уберите секреты и лишние персональные данные. Перед использованием сверьте результат с оригиналом.',
  'Remove inserted task': 'Убрать задание',
  'Work text': 'Текст запроса',
  'I agree to send this text to the listed recipients at the expense of {0}.':
    'Разрешаю отправить текст указанным получателям. Платит {0}.',
  'The draft and answer are cleared when you leave these settings.':
    'При выходе из этих настроек черновик и ответ исчезнут.',
  'Send work text': 'Отправить запрос',
  'Start a new request': 'Новый запрос',
  'The request finished after you left. The answer was not saved. A new request may use more credits.':
    'Запрос выполнен после выхода из настроек. Ответ не сохранён. Новый запрос может стоить дополнительных кредитов.',
  'Terms changed. Your text was not sent. Review the new terms before confirming.':
    'Условия изменились. Текст не отправлен. Проверьте новые условия перед подтверждением.',
  'Answer': 'Ответ',
  'A spending limit has been reached or is reserved for pending requests.':
    'Лимит исчерпан или зарезервирован под текущие запросы.',
  'Charges are being checked. New requests are paused.':
    'Идёт сверка расходов. Новые запросы приостановлены.',
  'There is no active budget period.': 'Сейчас нет действующего бюджета.',
  'Work text is unavailable for this account.': 'Рабочие запросы недоступны для этого аккаунта.',
  'Paid by your company. Processed by': 'Платит компания. Обработку выполняет',
  'The gateway and external model receive the conversation. Administrators of this device or server may have access.':
    'Переписка поступает на шлюз и в модель. Доступ возможен у администраторов устройства или сервера.',
  'Visible to your employer': 'Что видит компания',
  'Employee': 'Сотрудник',
  'Credits used': 'Потрачено кредитов',
  'Reserved': 'В резерве',
  'Current credits and terms are unavailable. Refresh before sending.':
    'Расход и условия не удалось обновить. Перед отправкой обновите данные.',
  'Refresh terms': 'Обновить условия',
  'Shared practice quota': 'Общий лимит на практику',
  'Shared portion of the company budget': 'Выделенная доля бюджета компании',
  'Shared company budget': 'Общий бюджет компании',
  'The local copy is separate from your work chats. Personal notes stay on this device.':
    'Копия хранится отдельно от рабочих чатов. Личные заметки остаются на устройстве.',
  'Open personal space': 'Открыть личное пространство',
  'Nano': 'Нано',
  'Personal note · never sent automatically': 'Личная заметка · остаётся на устройстве',
  'Personal draft': 'Личный черновик',
  'No answer was confirmed. This request may have used credits. It will not be sent again automatically.':
    'Ответ не подтверждён. Возможно списание кредитов. Автоматического повтора не будет.',
  'Keep draft and review terms': 'Оставить черновик и проверить условия',
  'Retry uses the same request ID. An accepted request cannot be charged again or replayed.':
    'При повторе сохранится номер запроса. Если сервер уже принял запрос, повторной оплаты не будет. Вернуть потерянный ответ нельзя.',
  'Retry the same request': 'Повторить с тем же номером',
  'Keeping the draft ends this attempt. Sending it as a new request may use more credits.':
    'Если оставить черновик, следующая отправка будет новым запросом с возможным списанием кредитов.',
  'Sending shares this draft and the conversation above with the listed processors.':
    'При отправке указанные выше обработчики получат черновик и всю переписку в этом окне.',
  'Send using company credits': 'Отправить за счёт компании',
  'Saved on this device': 'Сохранено на этом устройстве',
  'Save locally': 'Сохранить на устройстве',
  'Could not confirm the change. Check your connection and personal storage.':
    'Изменение не подтверждено. Проверьте подключение и локальное хранилище.',
  'Delete this personal history, draft and note from this device?':
    'Удалить с устройства личную переписку, черновик и заметку?',
  'Delete local data': 'Удалить с устройства',
  'Clear personal space': 'Очистить личное пространство',
  'Work requests, practice, counters and company sections': 'Рабочие запросы, практика, счётчики и разделы организации',
  'Open company settings': 'Открыть настройки компании',
  'Organization or workspace': 'Организация или пространство',
  'Role': 'Роль',
  'Owner': 'Владелец',
  'Administrator': 'Администратор',
  'Member': 'Участник',
  'Nano Cloud': 'Облако Нано',
  'Sign in to choose a workspace.': 'Войдите, чтобы выбрать рабочее пространство.',
  'Safe mode is on: company settings are not available.': 'Включён безопасный режим: настройки компании недоступны.',
  'No company workspace is connected to this account.': 'К этому аккаунту не подключена организация.',
  'Choose a company workspace above.': 'Выберите рабочую организацию выше.',
  'Company settings are not available in “{0}”.': 'В пространстве «{0}» корпоративные настройки недоступны.',
  'Local company tools are unavailable in this session. Refresh or sign in again.': 'Локальные корпоративные инструменты недоступны в этом сеансе. Обновите статус или войдите снова.',
  'Loading company settings…': 'Загружаем настройки компании…',
};
