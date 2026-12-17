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
};
