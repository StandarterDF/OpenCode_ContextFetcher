# AGENTS.md — архитектура OpenCode_LocalAI

## Назначение

Плагин OpenCode V2, который берёт список моделей с локального
OpenAI-совместимого сервера (llama.cpp / llama-swap) и делает их доступными в
OpenCode.

Задача: снять ручное перечисление моделей в `opencode.json` и подхватывать
смену моделей на сервере без перезапуска.

## Ключевое ограничение платформы

На OpenCode **2.0.24** отдельный (не-каталожный) провайдер зарегистрировать
нельзя. Проверено, что не работает ни один документированный путь:

- `providers.<new_id>` в `opencode.json` — парсится, но в реестр не попадает;
- `ctx.provider.transform` → `editor.add({info, models})` — попадает в реестр
  (`ctx.provider.list()` его видит), но провайдер никогда не становится
  активным (`GET /api/provider` его не показывает), поэтому модель не
  выбирается (`Model unavailable`);
- то же с `integrationID` существующей интеграции, с активным credential и с
  `sourceConnection`; поле `canonical` не помогает;
- встроенный discovery (Ollama/LM Studio/vLLM) опрашивает дефолтные порты, но
  тоже не активирует провайдера.

При этом **добавление моделей к уже активному каталожному провайдеру** через
`providers` и через `ctx.model.transform` → `editor.update(...)` работает.
Активны только провайдеры с рабочим подключением (`opencode`, `opencode-go`).

Полный лог проверок — в `INVESTIGATION.md`.

## Рабочая схема

Плагин прикрепляет локальные модели к активному провайдеру `host` (по
умолчанию `opencode`) как **алиасы** `<host>/<prefix><localID>`. Для каждого
алиаса через `editor.update(host, alias, draft => …)` задаются:

| Поле | Значение | Зачем |
|---|---|---|
| `modelID` | `options.baseModel` (`big-pickle`) | каталожный id, без него модель не материализуется |
| `settings.baseURL` | локальный сервер `/v1` — задаётся **у каждой модели** | перенаправление запросов; перекрывает устаревший провайдерский `baseURL` |
| `body.model` | реальный id на сервере | подмена имени модели в теле запроса |
| `limit` / `capabilities` | из `/v1/models` | корректный контекст и модальности |
| `variants` | из `meta.reasoning_effort` | режимы `#low`/`#high`/`#off` в `/models` |
| `compatibility` | `reasoningField: "reasoning_content"` для reasoning-моделей | поток мыслей читается из ответа сервера |
| `cost` | `0/0` | алиас не отключается `opencode.models-disabler` |
| `enabled` / `status` | `true` / `active` | выбор в `/models` |

## Файлы

| Файл | Роль |
|---|---|
| `plugin/index.js` | Сам плагин. Экспортирует объект с `id` и `setup(ctx)`. Внешних зависимостей нет. |
| `plugin/package.json` | `"type": "module"` — обязательно, т.к. `index.js` использует ESM `import`. |
| `opencode.json` | Проектный конфиг (только `$schema`). Плагин подключается глобально. |
| `install.bat` | Копирует `plugin/` в глобальный каталог плагинов OpenCode (Windows) и удаляет устаревший `localai-context`. |
| `README.md` | Описание, установка, настройка, проверка. |
| `INVESTIGATION.md` | Лог расследования ограничения платформы. |
| `CHANGES.md` | Незакоммиченные изменения. |
| `AGENTS.md` | Этот файл. |
| `LICENSE` | MIT. |

## Точка входа

```js
export default {
  id: "localai.discovery",
  async setup(ctx) { ... return cleanup }
}
```

Возвращаемая функция останавливает таймер и делает `registration.dispose()`.

## Поток данных

1. `setup(ctx)` читает `ctx.options` (`host`, `baseModel`, `prefix`, `tools`,
   `refreshMs`, `baseURL`, `logFile`).
2. Регистрируется `ctx.model.transform(callback)`. Callback синхронный и
   повторяемый: удаляет модели, которые плагин публиковал в прошлый раз
   (`managedAliases`) и которых больше нет в инвентаре, затем через
   `editor.update(host, alias, …)` создаёт/обновляет алиасы из уже загруженного
   `inventory`. Модели, заданные в `opencode.json` вручную, не трогает.
3. `refresh()`: `ensureBaseURL()` → `GET {baseURL}/v1/models` → `toDescriptor()`
   для каждой записи → сортировка по id → сравнение сигнатуры
   (`id:context:tools:effort`).
   `ensureBaseURL()` работает только без явного `baseURL`/`LOCALAI_BASE_URL`:
   берёт `router_port` из `%LOCALAPPDATA%\LlamaVault\settings.json`, затем
   пробует `PROBE_PORTS`; при неудачном опросе сбрасывает найденный порт, чтобы
   следующий тик искал заново.
4. Если сигнатура изменилась — `inventory` и `inventoryAliases` перезаписываются,
   вызывается `await ctx.model.reload()` (переигрывает transform).
5. `setInterval(refreshMs)` повторяет шаг 3.

## Ключевые функции (`plugin/index.js`)

| Функция | Назначение |
|---|---|
| `log(message)` | Пишет в `console.log` и (если задан `LOCALAI_DEBUG`) в файл. |
| `endpointUrl(baseURL)` | Нормализует адрес до суффикса `/v1`. |
| `modelsUrl(baseURL)` | Собирает URL `/v1/models`. |
| `fetchEntries(baseURL)` | `GET /v1/models`, поддерживает `data[]` и `models[]`. |
| `probe(baseURL)` | Быстрый `GET /v1/models` с таймаутом: слушает ли кто-то этот порт. |
| `llamavaultBaseURL()` | Читает `router_host`/`router_port` из `%LOCALAPPDATA%\LlamaVault\settings.json`, `0.0.0.0` → `127.0.0.1`. |
| `candidateBaseURLs(options)` | Список кандидатов: `options.baseURL` → `LOCALAI_BASE_URL` → LlamaVault → `PROBE_PORTS`. |
| `resolveBaseURL(options)` | Первый кандидат, ответивший на `/v1/models`; иначе первый в списке. |
| `argValue(args, names)` | Флаг из `status.args` (llama-swap): `--ctx-size 65536` / `--ctx-size=65536`. |
| `presetValue(preset, keys)` | `key = число` из `status.preset`. |
| `readContext(entry)` | Контекст: поля API → `status.args` → `status.preset` → fallback. |
| `readModalities(entry)` | `capabilities.input/output` из `architecture.input_modalities`. |
| `readReasoningEffort(entry)` | Уровни мышления: `meta.reasoning_effort`, `meta.reasoning_effort_levels`, `reasoning_effort`, `chat_template_caps.reasoning_effort_levels`. |
| `toDescriptor(entry, tools)` | Лёгкий дескриптор модели для transform (id, limit, capabilities, variants, compatibility). |

## Настройки (константы в `plugin/index.js`)

| Константа | Значение | Смысл |
|---|---|---|
| `HOST_PROVIDER` | `opencode` | Активный провайдер-носитель алиасов. |
| `BASE_MODEL` | `big-pickle` | Каталожный `modelID` для материализации алиасов. |
| `ALIAS_PREFIX` | `local-` | Префикс алиасов. |
| `FALLBACK_BASE_URL` | `http://127.0.0.1:9936` | Адрес последнего шанса, когда автопоиск не нашёл ответивший порт (переопределяется `LOCALAI_BASE_URL`). |
| `PROBE_PORTS` | `9936, 9931, 9932, 8080, 1234, 11434` | Порты, которые перебирает автопоиск, если LlamaVault не подсказал порт. |
| `PROBE_TIMEOUT_MS` | `1500` | Таймаут одной пробы порта. |
| `LLAMAVAULT_SETTINGS` | `%LOCALAPPDATA%\LlamaVault\settings.json` | Источник `router_port` — LLamaVault пишет его при каждой перенастройке роутера. |
| `REFRESH_MS` | `30000` | Период опроса `/v1/models`. |
| `FALLBACK_CONTEXT` | `32768` | Контекст, если сервер не сообщил размер. |
| `TOOLS` | `false` | Tool calling выключен по умолчанию. |

## Переменные окружения

| Переменная | Назначение |
|---|---|
| `LOCALAI_DEBUG` | Путь к файлу отладочного лога. |
| `LOCALAI_BASE_URL` | Адрес локального сервера; **отключает автопоиск порта**. |

## Внешние зависимости

Нет. Только Node.js (`node:fs`, `node:os`, `node:path`, глобальный `fetch`,
`setInterval`) и plugin-context OpenCode: `ctx.options`, `ctx.model.transform`,
`ctx.model.reload`, `ctx.model.list`.

## Архитектурные ограничения

- Схема зависит от наличия активного каталожного провайдера (`host`). Если
  сменить `host`, он обязан быть активным, и его `baseModel` — существующим.
- Плагин трогает только модели хоста с префиксом `prefix`; чужие не изменяет.
- Алиасы наследуют контекст/возможности базовой модели, если не переопределены;
  плагин всегда проставляет `limit` и `capabilities` явно.
- `opencode.models-disabler` совместим: алиасы дешевые (`cost 0/0`) и потому
  остаются включёнными. Если `unknown: "disable"` (по умолчанию) и у алиаса не
  было бы `cost`, он был бы отключён — поэтому `cost` обязателен.
- Порты из `PROBE_PORTS` — намеренный список «частых» адресов, а не сканирование
  диапазона: проба ограничена таймаутом и локальным хостом.
- Провайдерский `settings.baseURL` в `opencode.json` всё ещё нужен для случая,
  когда какая-то локальная модель не попала под transform; поэтому при смене
  порта роутера его тоже стоит поправить (иначе у не-алиасных моделей останется
  старый адрес).
