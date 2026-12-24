import { legacyRu } from './legacyRu';
import { featureRu } from './ru';
import { russianUi } from './russianUi';
import { shellRu } from './shellRu';

/**
 * Work locations and cloud conversations (ADR-084), and the shared
 * conversation surface the cloud location shows (the same Russian copy as
 * `packages/nano-ui/src/conversationLocale.ts`). Looked up last, so an
 * existing translation of the same English text keeps its wording.
 */
const locationRu: Readonly<Record<string, string>> = {
  'Nano Cloud': 'Облако Нано',
  'Show this computer': 'Показать этот компьютер',
  'Reading Nano Cloud…': 'Загрузка облака Нано…',
  'Conversations': 'Разговоры',
  'Refresh conversations': 'Обновить разговоры',
  'No conversations yet': 'Разговоров пока нет',
  'Untitled conversation': 'Разговор без названия',
  'Saved in Nano Cloud, workspace {0}.': 'Сохраняется в облаке Нано, рабочее пространство «{0}».',
  'Saved in Nano Cloud.': 'Сохраняется в облаке Нано.',
  'Ask Nano anything…': 'Спросите Нано о чём угодно…',
  'Reply to Nano…': 'Ответить Нано…',
  'Starting the conversation…': 'Начинаю разговор…',
  'Stop reply': 'Остановить ответ',
  'Check conversation': 'Проверить разговор',
  'Send again': 'Отправить ещё раз',
  'Could not load this conversation': 'Не удалось загрузить этот разговор',
  'This conversation is no longer available.': 'Этот разговор больше недоступен.',
  'Cloud attachments cannot be opened in Nano Desktop yet.': 'Облачные вложения пока нельзя открыть в приложении Нано.',
  'The reply could not be completed.': 'Не удалось завершить ответ.',
  'The reply was stopped.': 'Ответ остановлен.',
  'A reply is still being written in Nano Cloud. Reconnect to follow it.': 'В облаке Нано ещё готовится ответ. Подключитесь снова, чтобы увидеть продолжение.',
  'The connection to this reply was lost. It may still be running in Nano Cloud.': 'Связь с облаком Нано прервалась. Возможно, ответ ещё готовится.',
  'Nano Desktop stopped following this reply while another location was shown. It continues in Nano Cloud.':
    'Пока вы работали в другом месте, получение ответа приостановилось. Ответ продолжает готовиться в облаке Нано.',
  'Nano Desktop could not confirm that Nano Cloud received this message. It was not sent again.':
    'Нет подтверждения, что облако Нано получило сообщение. Повторной отправки не было.',
  'Another reply is still being written in this conversation. Send your message when it has finished.':
    'В этом разговоре ещё пишется другой ответ. Отправьте сообщение, когда он завершится.',
  'Nano Cloud no longer knows this reply. The conversation shows what Nano Cloud saved; the end of the reply may be missing.':
    'В облаке Нано нет сведений об этом ответе. Показана сохранённая часть разговора. Конец ответа может отсутствовать.',
  'Could not reconnect to this reply. It may still be running in Nano Cloud.': 'Не удалось подключиться снова. Возможно, ответ ещё готовится в облаке Нано.',
  // Refusals of the cloud conversations family (`NANO_CLOUD_ERROR_COPY`).
  'Nano Cloud did not accept this request.': 'Облако Нано отклонило запрос.',
  'Nano Cloud is off in safe mode.': 'В безопасном режиме облако Нано отключено.',
  'Your Nano account or workspace changed. The list was refreshed.': 'Аккаунт Нано или рабочее пространство изменились. Список обновлён.',
  'This version of Nano Desktop is too old for the Nano server. Update the app to continue.': 'Чтобы подключиться к серверу Нано, обновите приложение Нано.',
  'Sign in again to let Nano Desktop use your cloud conversations.': 'Войдите снова, чтобы открыть облачные диалоги в приложении Нано.',
  'This Nano mode is not available to you.': 'Этот режим Нано вам недоступен.',
  'That workspace is no longer available.': 'Это рабочее пространство больше недоступно.',
  'Your profile in this workspace is not active.': 'Ваш профиль в этом рабочем пространстве не активен.',
  'Nano Cloud no longer knows this reply.': 'В облаке Нано нет сведений об этом ответе.',
  'This reply has already finished.': 'Этот ответ уже завершён.',
  'This request was already answered.': 'На этот запрос уже ответили.',
  'Nano Cloud is unavailable right now. Try again later.': 'Облако Нано сейчас недоступно. Попробуйте позже.',
  'This Nano server does not support cloud conversations in Nano Desktop yet.': 'Этот сервер Нано пока не поддерживает облачные диалоги в приложении Нано.',
  'Nano Desktop is already reading this reply.': 'Приложение Нано уже получает этот ответ.',
  'Nano Desktop could not read the answer of Nano Cloud.': 'Не удалось прочитать ответ облака Нано.',
  'The Nano Cloud action could not be completed.': 'Не удалось выполнить действие в облаке Нано.',
  // The shared conversation surface.
  'Could not load history. Try again.': 'Не удалось загрузить историю. Попробуйте ещё раз.',
  'Could not load the full answer. Try again.': 'Не удалось загрузить полный ответ. Попробуйте ещё раз.',
  'Could not open attachment.': 'Не удалось открыть вложение.',
  'Could not reconnect.': 'Не удалось восстановить соединение.',
  'Reconnecting…': 'Восстановление соединения…',
  'Disconnected': 'Соединение потеряно',
  'Reconnect': 'Восстановить соединение',
  'Retry history': 'Повторить загрузку истории',
  'Attachments': 'Вложения',
  'Download attachment': 'Скачать вложение',
  'Attachment unavailable': 'Вложение недоступно',
  'Refresh search': 'Обновить поиск',
  'Preview unavailable. Open the attachment to continue.': 'Предпросмотр недоступен. Откройте вложение.',
  'Approval requests': 'Запросы подтверждения',
  'Message actions': 'Действия с сообщением',
  'Copy message': 'Скопировать сообщение',
  'Could not complete the message action.': 'Не удалось выполнить действие с сообщением.',
};

/** Russian UI copy, loaded on demand; conversation text is never translated. */
export function lookupRussian(value: string): string | undefined {
  return russianUi[value] ?? shellRu[value] ?? featureRu[value] ?? legacyRu[value] ?? locationRu[value];
}
