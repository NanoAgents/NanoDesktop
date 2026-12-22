/**
 * Russian UI copy of personal cloud conversations: search, attachments,
 * temporary chats, corrections, branches, linked conversations, downloads and
 * print. Keys are the English source strings (`ru/index.ts` merges them).
 */
export const cloudRichRu: Readonly<Record<string, string>> = {
  // Refusals of the rich family (NANO_CLOUD_RICH_ERROR_COPY)
  'A reply is still being written in this conversation. Try again when it has finished.': 'В этом диалоге ещё пишется ответ. Повторите, когда он закончится.',
  'Nano cannot take a correction right now. Send it as a new message instead.': 'Сейчас Нано не может принять уточнение. Отправьте его новым сообщением.',
  'Nano Cloud cannot do this for this conversation.': 'В облаке Нано это действие для данного диалога недоступно.',
  'Nano Cloud does not accept this file type or content.': 'Облако Нано не принимает файлы такого типа или с таким содержимым.',
  'Too many attachments for one message.': 'Слишком много вложений для одного сообщения.',
  'The attachments are too large for one message.': 'Вложения слишком большие для одного сообщения.',
  'This file is empty.': 'Этот файл пустой.',
  'A file is still uploading. Send when every file is uploaded.': 'Файл ещё загружается. Отправьте, когда загрузятся все файлы.',
  'An attached file changed after this message was first sent. Attach it again to send it as a new message.':
    'Вложенный файл изменился после первой отправки сообщения. Прикрепите его заново, чтобы отправить новым сообщением.',
  'Nano Cloud no longer has an uploaded file. Upload it again.': 'В облаке Нано больше нет загруженного файла. Загрузите его снова.',
  'Nano Cloud dropped the partial upload. Start the upload again.': 'В облаке Нано сброшена незавершённая загрузка. Начните загрузку заново.',
  'The storage of your profile is full.': 'Хранилище профиля заполнено.',
  'The file changed after you picked it. Pick it again.': 'Файл изменился после выбора. Выберите его снова.',
  'Nano Desktop could not read or write the file.': 'В Нано Десктоп не удалось прочитать или записать файл.',
  'This file is no longer available.': 'Этот файл больше недоступен.',
  'This file is no longer available in this window. Pick it again or reload the conversation.': 'В этом окне файл больше недоступен. Выберите его снова или обновите диалог.',
  'This file is already being uploaded or sent.': 'Этот файл уже загружается или отправляется.',
  'This suggestion was already decided.': 'По этому предложению уже принято решение.',
  'No further linked conversation can start right now.': 'Сейчас нельзя запустить ещё один связанный диалог.',
  'Linked conversations are turned off.': 'Связанные диалоги выключены.',
  'This linked conversation is no longer available.': 'Этот связанный диалог больше недоступен.',
  'The linked conversation did not take this decision.': 'Связанный диалог не принял это решение.',
  'The system file dialog could not open.': 'Не удалось открыть системное окно выбора файла.',

  // Search
  'Search conversations': 'Поиск по диалогам',
  'Searching…': 'Ищем…',
  'Type a longer query.': 'Введите запрос подлиннее.',
  'This query is too long.': 'Запрос слишком длинный.',
  'Search failed. Try again.': 'Поиск не удался. Попробуйте ещё раз.',
  'Nothing found.': 'Ничего не найдено.',
  '{0} found': 'Найдено: {0}',
  'Conversations are still being indexed; some may be missing.': 'Диалоги ещё индексируются, часть может не найтись.',
  Conversation: 'Диалог',

  // Attachments
  Attachments: 'Вложения',
  'Upload failed.': 'Загрузка не удалась.',
  'Another upload of this file is running.': 'Этот файл уже загружается в другом запросе.',
  'Upload interrupted.': 'Загрузка прервалась.',
  'Upload of {0}': 'Загрузка {0}',
  'Continue upload': 'Продолжить загрузку',
  'Remove {0}': 'Убрать {0}',
  Remove: 'Убрать',
  'Attach files': 'Прикрепить файлы',
  'Attachments and search are not available right now.': 'Вложения и поиск сейчас недоступны.',

  // Modes, temporary chats, corrections
  Mode: 'Режим',
  'Default mode': 'Режим по умолчанию',
  'Not in your plan': 'Нет в вашем тарифе',
  'Not enough credits': 'Недостаточно кредитов',
  'Turned off': 'Выключен',
  'Temporary chat': 'Временный чат',
  'Leave the temporary chat — Nano deletes the conversation if it can': 'Выйти из временного чата и по возможности удалить диалог',
  'Temporary chat: deleted when you leave it, if Nano can': 'Временный чат по возможности удалится при выходе',
  'It is not shown in the conversation list here. If Nano cannot delete it when you leave it, it tries again the next time you open this place on this device. If you sign out before that, it may stay undeleted and come back as an ordinary conversation.':
    'Временный чат скрыт из списка. Если не удастся удалить его при выходе, Нано повторит попытку при следующем открытии облака на этом устройстве. Если до этого выйти из аккаунта, чат может сохраниться и вернуться в список обычных диалогов.',
  'Correct the running reply': 'Уточнить идущий ответ',
  'Send correction': 'Отправить уточнение',
  'The reply takes your correction into account.': 'Ответ учтёт ваше уточнение.',
  'It is not known whether the correction arrived. It was not sent again.': 'Неизвестно, дошло ли уточнение. Повторно оно не отправлялось.',
  'This correction is too long.': 'Уточнение слишком длинное.',
  'The correction was not sent.': 'Уточнение не отправлено.',
  'Your correction': 'Ваше уточнение',
  'Move to the message field': 'Перенести в поле сообщения',
  'Discard correction': 'Удалить уточнение',
  'The reply ended before this correction was sent. You can send it as a new message.': 'Ответ закончился раньше, чем уточнение было отправлено. Его можно отправить новым сообщением.',

  // Linked conversations
  'Linked conversations': 'Связанные диалоги',
  Start: 'Запустить',
  Dismiss: 'Отклонить',
  Stop: 'Остановить',
  'It is not known whether your decision arrived. It was not sent again.': 'Неизвестно, дошло ли ваше решение. Повторно оно не отправлялось.',
  'The decision was not taken.': 'Решение не принято.',

  // Branches, downloads and print of a conversation
  'It is not known whether the branch was created. It was not created again; the conversation list shows it if it was.':
    'Неизвестно, создалась ли ветка. Повторно она не создавалась; если ветка создана, она появится в списке диалогов.',
  'The download broke off. Nothing was saved; the chosen file is unchanged.': 'Скачивание прервалось. Ничего не сохранено, выбранный файл не изменился.',
  'Print conversation': 'Напечатать диалог',
  'Preparing the conversation for printing…': 'Готовим диалог к печати…',
  'Could not prepare the conversation for printing. Try again.': 'Не удалось подготовить диалог к печати. Попробуйте ещё раз.',
};
