# Изменения (незакоммичено)

## 0.6.0 — режимы мышления как варианты модели

- Плагин читает уровни reasoning effort из ответа `/v1/models`:
  `meta.reasoning_effort` (так их отдаёт llama.cpp / rustingstrata),
  `meta.reasoning_effort_levels`, `reasoning_effort` и
  `chat_template_caps.reasoning_effort_levels`.
- Для модели с уровнями публикуются варианты `<model>#<level>` с
  `settings.reasoningEffort`; openai-compatible провайдер отправляет выбранный
  уровень как `reasoning_effort` в `/v1/chat/completions`. Проверено на
  `Qwen4-35B-A3B-GSQ-RCO-GGUF`: `off → low → high → xhigh`.
- `off`/`none` отключает мышление, остальные уровни задают effort.
- `draft.variants` теперь заполняется из инвентаря, а не очищается, поэтому
  режимы видны в `/models` и переключаются без перезапуска OpenCode.
- Для reasoning-моделей выставляется
  `compatibility.reasoningField = "reasoning_content"` и
  `requireReasoning: false`: поток мыслей читается, но не навязывается серверу
  в предыдущих сообщениях.
- Сигнатура инвентаря учитывает effort-уровни — изменение списка режимов на
  сервере подхватывается следующим опросом.
- **Исправлено удаление исчезнувших моделей:** плагин помнит, какие модели
  публиковал сам, и удаляет только их. В native-режиме префикс пустой, поэтому
  старая проверка `id.startsWith(prefix)` совпадала со всеми моделями хоста и
  могла циклически удалять модели, заданные в `opencode.json`.

## 0.5.0 — порт локального сервера определяется автоматически

- **Причина правки:** плагин был захардкожен на `127.0.0.1:9936`, а роутер
  LlamaVault после перенастройки слушает `9931` (`%LOCALAPPDATA%\LlamaVault\settings.json`
  → `router_port: 9931`). В логе `localai-discovery.log` это выглядело как
  `discovery failed: ECONNREFUSED`, и в OpenCode не появлялось ни одной локальной
  модели — плагин молча ничего не публиковал.
- **Автопоиск порта:** если `options.baseURL` и `LOCALAI_BASE_URL` не заданы,
  адрес берётся из `router_port` LlamaVault (с `0.0.0.0` → `127.0.0.1`), а затем
  пробуются порты `9936`, `9931`, `9932`, `8080`, `1234`, `11434`. Первый, кто
  ответил на `GET /v1/models`, и используется.
- **Сброс при сбое:** если опрос упал, найденный порт забывается и следующий тик
  (через 30 с) ищет заново — перезапуск роутера на другом порту подхватывается
  без перезапуска OpenCode.
- **`settings.baseURL` теперь у каждой модели**, а не только в
  `providers.localai.settings`. Так устаревший порт в `opencode.json` больше не
  ломает уже опубликованные модели в нативном режиме.
- Явный `baseURL` в `options` или `LOCALAI_BASE_URL` по-прежнему отключает
  автопоиск («pinned»-режим) — для случая, когда на хосте несколько серверов.
- Глобальный `opencode.json`: `providers.localai.settings.baseURL` переведён на
  актуальный порт `9931`. README/AGENTS обновлены.

## 0.4.3 — порт локального сервера 9936 и переменная окружения

- Значение по умолчанию `FALLBACK_BASE_URL` изменено с `http://127.0.0.1:9931`
  на `http://127.0.0.1:9936`: роутер llama-swap теперь слушает 9936.
- Добавлена переменная окружения `LOCALAI_BASE_URL`, переопределяющая адрес
  сервера без правки кода.
- Глобальный `opencode.json` (провайдер `localai` → `settings.baseURL`) и
  README/AGENTS обновлены на порт 9936.

## 0.4.2 — лимит вывода равен контексту

- `limit.output` у алиасов больше не константа `8192`, а равен `limit.context`
  модели. Локальные серверы не сообщают отдельный лимит генерации, а llama.cpp
  позволяет генерировать до `n_ctx` (README/AGENTS обновлены).
- Удалена константа `FALLBACK_OUTPUT`.

## 0.4.1 — порт локального сервера 9931

- Значение по умолчанию `FALLBACK_BASE_URL` изменено с
  `http://127.0.0.1:9932` на `http://127.0.0.1:9931` (README/AGENTS обновлены).

## 0.4.0 — рабочая схема через алиасы на активном провайдере

- **Исправлено (главное)**: плагин снова делает локальные модели доступными.
  Вместо попытки зарегистрировать свой провайдер (`ctx.provider.transform` →
  `editor.add`, что на 2.0.24 не активируется) модели публикуются как алиасы на
  уже активном каталожном провайдере (`host`, по умолчанию `opencode`) через
  `ctx.model.transform` → `editor.update(host, alias, …)`.
- Алиас задаёт `settings.baseURL` (локальный сервер), `body.model` (реальное имя
  модели), `limit`/`capabilities` из `/v1/models`, `cost 0/0` и `enabled: true`.
- `modelID` алиаса — каталожная модель хоста (`baseModel`, по умолчанию
  `big-pickle`): иначе OpenCode отбрасывает модель.
- Удаляются алиасы моделей, исчезших с сервера (по префиксу `prefix`).
- `ctx.provider.reload()` заменён на `ctx.model.reload()`.
- Новые опции: `host`, `baseModel`, `prefix`. Убраны `provider`, `name`,
  `integration` (регистрация своего провайдера больше не делается).
- README/AGENTS/INVESTIGATION обновлены: схема, ограничение платформы,
  настройка, проверка.
- Проверено на живом llama-swap: `opencode/local-gemma4-26a4b-styletune-rp`
  отвечает, `opencode models` показывает 10 алиасов.

## 0.3.0 — журнал расследования, плагин признан неработающим

- Добавлен `INVESTIGATION.md`: полный лог попыток, сырые ответы API,
  доказательства и шаги воспроизведения для issue.
- Добавлен `evidence/lmstudio-shim.mjs` — шим-конвертер в формат LM Studio, на
  котором доказано, что discovery не делает ни одного запроса.
- В README добавлено предупреждение: на OpenCode v2.0.24 плагин не работает.
- Временный каталог `tmp/` удалён.

## 0.2.2 — плагин регистрирует провайдера сам

- **Исправлено (главное)**: кастомный провайдер **не создаётся** из
  `opencode.json` и не входит в каталог models.dev, поэтому ни одна опция
  конфига его не поднимала. Теперь плагин добавляет провайдера целиком через
  `ctx.provider.transform` → `editor.add({ info, models })`.
- `editor.models.set()` оставлен как fallback на случай, если провайдер уже
  зарегистрирован (например, появится в будущей версии OpenCode).
- Блок `providers.localai` удалён из глобального `opencode.json`: плагин —
  единственный источник правды.
- `baseURL` нормализуется до `.../v1` — рантайм требует суффикс.
- Подключён credential интеграции `localai` (через `/api/integration/localai`).
- Документировано: `/connect` → Local Host больше не обязателен.

## 0.2.1 — починено обнаружение

- **Исправлено**: публикация инвентаря переведена с `ctx.provider.transform`
  (`editor.models.set`) на `ctx.model.transform` (`editor.update` +
  `editor.remove`). `ctx.provider.transform` работает только с каталогом
  models.dev и не видит кастомных провайдеров вообще.
- **Исправлено**: ID провайдера — `localai` строчными. С `LocalAI` провайдер
  не регистрировался (`ProviderNotFoundError`), поэтому не работал и плагин.
- **Новое**: лог по умолчанию пишется в
  `~/.config/opencode/localai-discovery.log` (`console.log` плагинов не
  попадает в `opencode.log`). Отключается опцией `logFile: false`.
- **Новое**: `draft.capabilities` / `draft.limit` дозаполняются, если
  `editor.update` создаёт модель с нуля.
- Документированы три главных правила: ID `localai`, обязательная
  bootstrap-модель, запрет явного `limit.context`.

## 0.2.0 — репозиторий переименован в OpenCode_LocalAI

- Плагин переименован: `localai.dynamic-context` → `localai.discovery`
  (`opencode-localai-discovery`, глобальный каталог `localai-discovery`).
- **Новое**: плагин публикует список моделей сам через
  `ctx.provider.transform` → `editor.models.set(...)`, больше не требует
  перечисления моделей в `opencode.json`.
- **Новое**: `limit.context` берётся из `status.args` (`--ctx-size`) и
  `status.preset` llama-swap, если сервер не отдаёт `context_length` и т.п.
- **Новое**: `capabilities.input/output` из `architecture.input_modalities`.
- **Новое**: список сортируется по id; при неизменном списке `reload()`
  не вызывается.
- Значения по умолчанию переведены на `http://127.0.0.1:9932`
  (llama-swap-роутер); `0.0.0.0` убран — по нему нельзя ходить как клиенту.
- Переменная окружения `LOCALAI_CONTEXT_DEBUG` → `LOCALAI_DEBUG`.
- Проектный `opencode.json` больше не подключает плагин локально.

## 0.1.0

- Первая версия: определение `limit.context` для локального
  OpenAI-совместимого сервера (`localai.dynamic-context`).