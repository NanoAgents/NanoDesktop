# Боты роя: какая модель как выглядит

Форма бота показывает модель, цвет показывает харнес, а роль видно по тому, что на боте надето: у лидера корона, у проверяющего очки. Исполнители без знаков.

Список собран 2026-12-25 из каталогов Codex, Antigravity и OpenCode. Его повторяет `apps/desktop/src/app/swarm/modelLooks.ts`; тест `modelLooks.test.ts` читает эту таблицу и сверяет каждое название. Новая модель: строка здесь и строка там.

Две модели одной семьи в одном рое получают разные формы: вторая берёт следующую из ряда своей семьи. Модель не из списка получает простую фигуру (квадрат, круг, треугольник и другие), всегда одну и ту же для своего названия.

| Модели | Форма | Почему |
| --- | --- | --- |
| Claude Opus 5.6, Claude Opus 5.5, Opus 5 | `witch-hat` | Magnum opus, великое делание алхимиков |
| Claude Sonnet 5.6, Claude Sonnet 5.5, Sonnet 5 | `book` | Сонет, книга стихов |
| Claude Haiku 5.5, Claude Haiku 4.5 | `blossom` | Хайку, цветущая сакура |
| Claude Fable 5.2, Claude Fable 5.1 | `fox` | Лиса из басен |
| Claude Instant | `cloud` | Claude, cloud |
| GPT-6.2-Sol, GPT-6.1-Sol, GPT-5.6-Sol | `sun` | Солнце |
| GPT-6.1 Terra, GPT-5.6-Terra | `sprout` | Земля |
| GPT-6-Luna, GPT-5.6-Luna | `moon` | Луна |
| GPT-6.3-Astra, GPT-6.2-Astra, GPT-6-Astra | `star` | Звезда |
| GPT OSS 120B, gpt-oss-20b | `gear` | Открытый код, механизм |
| Codex Auto Review, GPT-5.3 Codex | `scroll` | Кодекс, рукопись |
| GPT-5.5, GPT-4.1 mini, GPT-Reserve | `chat` | Чат |
| o3, o4-mini | `circle` | Буква «о» |
| Orchestrator (Neon), Orchestrator (Carbon) | `note` | Оркестр |
| Gemini Neon (High), Gemini 4 Neon | `lightbulb` | Неоновая лампа |
| Gemini 4 Argon | `flask` | Газ в колбе |
| Gemini Helium (High) | `balloon` | Шарик с гелием |
| Gemini Hydrogen (XHigh), Gemini 4 Hydrogen | `drop` | Водород, вода |
| Gemini Carbon (Medium), Gemini 4 Carbon | `gem` | Алмаз |
| Gemini 3.8 Flash, Gemini 3.1 Flash Lite | `bolt` | Вспышка |
| Gemma 4 31B IT | `crystal` | Gemma, драгоценный камень |
| DeepSeek V4 Pro, DeepSeek V4.1 Flash, DeepSeek R1 | `whale` | Кит с логотипа |
| Nemotron 3 Ultra, Nemotron 3.5 Lightning | `robot` | Роботы Nvidia |
| Qwen4 Max, Qwen3 Coder, Qwen Plus | `bear` | Талисман, медвежонок |
| GLM-5.3, GLM-5.3-Flash, GLM 4.6V | `brain` | Zhipu, «мудрость» |
| Kimi K3.1 Pro, kimi-k3 | `planet` | Moonshot, полёт в космос |
| MiniMax-M4, MiniMax M3.1 Flash | `controller` | Минимакс из теории игр |
| Grok 4.7, Grok 4.6 | `rocket` | Ракеты того же хозяина |
| Llama 4 Scout, Llama 3.1 8B | `llama` | Лама |
| Mistral Large 3, Ministral 8B, Codestral 2, Devstral Small | `cat` | Помощник Mistral зовётся Le Chat, «кот» |
| MiMo-V2.6-Pro | `onigiri` | Mi, «рис» |
| Hy4, Hunyuan Large | `bean` | Хуньюань, первозданный хаос без формы |
| Muse Ember 1.1 | `flame` | Уголёк |
| Muse Glimmer 1.5 | `sparkle` | Мерцание |
| Muse Spark 1.3, Muse Wonder | `palette` | Муза |
| Inkling 2 Mini | `octopus` | Чернила |
| Ling 3.2 Flash | `bell` | Лин, «колокольчик» |
| Step 5, Step 3.7 Flash | `stairs` | Ступени |
| Fugu Ultra v2 | `fish` | Рыба фугу |
| Seed 2.1 Pro, Doubao Seed 2.0 Code | `acorn` | Семя |
| Nova 2 Pro, Nova Lite 2 | `burst` | Вспышка новой |
| Amazon Ergo 1.0 | `lightbulb` | «Следовательно», вывод |
| Beam 1.0 | `camera` | Луч света |
| Arrow 2.5 | `arrow` | Стрела |
| Command A, Command R7B | `shield` | Командование |
| Sonar Pro | `magnifier` | Поиск Perplexity |
| ERNIE 5 | `bear` | Baidu, лапа медведя на логотипе |
| Hermes 4 405B | `bird` | Крылья Гермеса |
| Falcon 3 | `bird` | Сокол |
| Granite 4 | `mountain` | Гранит |
| Solar Pro 3 | `sun` | Солнце |
| Mercury 2 | `drop` | Капля ртути |
| Aion 3.5 | `planet` | Вечность, космос |
| Big Pickle | `cactus` | Зелёный и колючий |
| Flint 1.1 Free | `mountain` | Кремень |
| Auto | `gear` | Подбирает сам |
| Smart | `brain` | Умный |
| Fast | `bolt` | Быстрый |
| Free | `bird` | Свободный |
