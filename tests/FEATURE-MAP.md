# Карта покрытия функциональности Paint

Краткая карта связывает продуктовые области с тестовыми модулями. Полный перечень сценариев и точные связи хранятся в [машинно-читаемом манифесте](feature-map.json).

**Областей:** 18. **Браузерных сценариев:** 211. **Модулей браузерных сценариев:** 10. **Файлов тестов:** 27.

## Рисование кистью и обработка штрихов

Создание мазков, очередь ввода, альфа-канал, отмена и корректная фиксация штриха.

- **Модульные тесты:** `tests/unit/pixel-core.test.js`, `tests/unit/history.test.js`, `tests/unit/pointer-gesture.test.js`
- **Интеграционные тесты:** `tests/integration/browser.test.js`
- **Браузерные тесты:** 7 сценариев; `tests/integration/browser/editing-tools.cases.js`, `tests/integration/browser/real-input.cases.js`

## Выделение, маски и трансформации

Создание и комбинирование выделений, перемещение, вращение, изменение размера и фиксация масок.

- **Модульные тесты:** `tests/unit/pixel-core.test.js`, `tests/unit/history.test.js`, `tests/unit/selection-mask.test.js`
- **Интеграционные тесты:** `tests/integration/browser.test.js`
- **Браузерные тесты:** 35 сценариев; `tests/integration/browser/accessibility.cases.js`, `tests/integration/browser/editing-tools.cases.js`, `tests/integration/browser/interface-rendering.cases.js`, `tests/integration/browser/pixel-processing.cases.js`, `tests/integration/browser/real-input.cases.js`, `tests/integration/browser/sparse-rendering.cases.js`

## Прямоугольный инструмент и растеризация

Геометрия прямоугольников, ограничение координат холстом, квадратные пропорции, округлённые контуры и пропуск холостых пиксельных операций.

- **Модульные тесты:** `tests/rectangle.test.cjs`
- **Интеграционные тесты:** `tests/integration/browser.test.js`
- **Браузерные тесты:** 1 сценарий; `tests/integration/browser/real-input.cases.js`

## Заливка, волшебная палочка и пиксельные операции

Flood fill, выбор связных областей, отмена длительных операций и точность пиксельных результатов.

- **Модульные тесты:** `tests/unit/pixel-core.test.js`, `tests/unit/pixel-operations.test.js`
- **Интеграционные тесты:** `tests/integration/browser.test.js`
- **Браузерные тесты:** 26 сценариев; `tests/integration/browser/document-storage.cases.js`, `tests/integration/browser/editing-tools.cases.js`, `tests/integration/browser/pixel-processing.cases.js`, `tests/integration/browser/real-input.cases.js`

## Слои и история изменений

Добавление, удаление, видимость и объединение слоёв; undo/redo и корректность снимков истории.

- **Модульные тесты:** `tests/unit/history.test.js`
- **Интеграционные тесты:** `tests/integration/browser.test.js`
- **Браузерные тесты:** 9 сценариев; `tests/integration/browser/document-storage.cases.js`, `tests/integration/browser/editing-tools.cases.js`, `tests/integration/browser/interface-rendering.cases.js`, `tests/integration/browser/project-io.cases.js`

## Текстовый инструмент

Создание и редактирование текстовых полей, перенос строк, сегментация Unicode, перемещение и растеризация.

- **Модульные тесты:** `tests/unit/font-catalog.test.js`, `tests/unit/text-layout.test.js`
- **Интеграционные тесты:** `tests/integration/browser.test.js`
- **Браузерные тесты:** 24 сценария; `tests/integration/browser/accessibility.cases.js`, `tests/integration/browser/editing-tools.cases.js`, `tests/integration/browser/real-input.cases.js`

## Палитра, панель инструментов и доступность интерфейса

Состояния инструментов, названия и роли элементов, клавиатурная активация, диалоги и элементы палитры.

- **Модульные тесты:** `tests/unit/styles.test.js`
- **Интеграционные тесты:** `tests/integration/browser.test.js`
- **Браузерные тесты:** 14 сценариев; `tests/integration/browser/accessibility.cases.js`, `tests/integration/browser/editing-tools.cases.js`, `tests/integration/browser/interface-rendering.cases.js`

## Каталог системных шрифтов

Получение установленных шрифтов через актуальные API Chromium и корректное поведение при отказе в разрешении.

- **Модульные тесты:** `tests/unit/font-catalog.test.js`
- **Интеграционные тесты:** `tests/integration/browser.test.js`
- **Браузерные тесты:** 3 сценария; `tests/integration/browser/accessibility.cases.js`, `tests/integration/browser/interface-rendering.cases.js`

## Холст, масштабирование и композиция

Отрисовка документа, масштабирование, композиция viewport, отображение сетки и привязка операций к её линиям.

- **Модульные тесты:** `tests/unit/pixel-core.test.js`, `tests/unit/pointer-gesture.test.js`
- **Интеграционные тесты:** `tests/integration/canvas-compat.test.js`, `tests/integration/browser.test.js`
- **Браузерные тесты:** 23 сценария; `tests/integration/browser/editing-tools.cases.js`, `tests/integration/browser/interface-rendering.cases.js`, `tests/integration/browser/sparse-rendering.cases.js`

## Разрежённое хранение и большие документы

Тайловое хранение, большие координаты и маски, кеши, управление памятью и сложность операций.

- **Модульные тесты:** `tests/unit/pixel-core.test.js`, `tests/unit/history.test.js`
- **Интеграционные тесты:** `tests/integration/browser.test.js`
- **Браузерные тесты:** 4 сценария; `tests/integration/browser/document-storage.cases.js`, `tests/integration/browser/sparse-rendering.cases.js`

## Внутренний и системный буфер обмена

Копирование, вырезание и вставка выделений, PNG-представление и маршрутизация текстовой вставки.

- **Модульные тесты:** `tests/unit/pixel-core.test.js`
- **Интеграционные тесты:** `tests/integration/canvas-compat.test.js`, `tests/integration/browser.test.js`
- **Браузерные тесты:** 4 сценария; `tests/integration/browser/editing-tools.cases.js`

## Формат проекта, сохранение и открытие

Сериализация проекта SFP6 с CRC32, потоковая запись через File System Access API, Blob-download fallback для браузеров без системного picker, потоковый разбор метаданных и обратная совместимость с SFP1–SFP5.

- **Модульные тесты:** `tests/unit/project-serializer.test.js`, `tests/unit/project-writer.test.js`, `tests/unit/resource-limits.test.js`
- **Интеграционные тесты:** `tests/integration/browser.test.js`, `tests/integration/opfs-exclusive.test.js`
- **Браузерные тесты:** 26 сценариев; `tests/integration/browser/interface-rendering.cases.js`, `tests/integration/browser/project-io.cases.js`

## Импорт изображений и PNG-экспорт

Декодирование изображений, lossless PNG с адаптивным выбором всех пяти фильтров, включая широкие сегментные строки с ограниченным объёмом памяти, пакетная обработка строк, потоковая запись через File System Access API и Blob-download fallback при отсутствии системного picker. Проверка консервативного определения прозрачности PNG, WebP и BMP сопоставлением с альфа-каналом декодированных изображений.

- **Модульные тесты:** `tests/unit/project-writer.test.js`
- **Интеграционные тесты:** `tests/integration/browser.test.js`, `tests/integration/canvas-compat.test.js`
- **Браузерные тесты:** 18 сценариев; `tests/integration/browser/editing-tools.cases.js`, `tests/integration/browser/project-io.cases.js`, `tests/integration/browser/sparse-rendering.cases.js`

## Автономный запуск и локальные ресурсы

Проверка локальных ссылок, отсутствие сетевых зависимостей и открытие исходной страницы через file://.

- **Модульные тесты:** —
- **Интеграционные тесты:** `tests/integration/resources.test.js`, `tests/integration/file-open.test.js`
- **Браузерные тесты:** 0 сценариев; —

## Жизненный цикл и освобождение ресурсов

Отмена операций при закрытии вкладки или потере фокуса, освобождение временных поверхностей и очистка состояния.

- **Модульные тесты:** `tests/unit/history.test.js`
- **Интеграционные тесты:** `tests/integration/browser.test.js`
- **Браузерные тесты:** 3 сценария; `tests/integration/browser/document-storage.cases.js`, `tests/integration/browser/editing-tools.cases.js`, `tests/integration/browser/sparse-rendering.cases.js`

## Сама тестовая инфраструктура

Воспроизводимый порядок, реестр браузерных кейсов, CDP-раннер, управление дочерними процессами, pointer-event helpers, диагностические артефакты, статический анализатор и измерение покрытия. Политика инвентаризации и регрессионный контроль ресурсных ограничений.

- **Модульные тесты:** `tests/unit/chromium.test.js`, `tests/unit/browser-order.test.js`, `tests/unit/static-analysis.test.js`, `tests/unit/coverage.test.js`, `tests/unit/browser-case-modules.test.js`, `tests/unit/child-process.test.js`, `tests/unit/failure-artifacts.test.js`, `tests/unit/pointer-events.test.js`, `tests/unit/resource-constraint-audit.test.js`, `tests/unit/api-support.test.js`
- **Интеграционные тесты:** `tests/integration/browser.test.js`, `tests/integration/canvas-compat.test.js`
- **Браузерные тесты:** 0 сценариев; —

## Управление слоями

Выбор и переупорядочивание слоёв, виртуализированный список, клавиатурная навигация и автоматические имена.

- **Модульные тесты:** `tests/unit/history.test.js`
- **Интеграционные тесты:** `tests/integration/browser.test.js`
- **Браузерные тесты:** 10 сценариев; `tests/integration/browser/layer-management.cases.js`

## Создание нового холста

Параметры нового документа, валидация размеров и цвета, сохранение редактируемого текста при отмене и защита от повторной активации подтверждения.

- **Модульные тесты:** —
- **Интеграционные тесты:** `tests/integration/browser.test.js`
- **Браузерные тесты:** 6 сценариев; `tests/integration/browser/new-canvas.cases.js`

## Покрытие кода

V8 Precise Coverage измеряет покрытие исполняемых JavaScript-операторов, а не ветвей. Сценарии, помеченные coverageExclude, продолжают выполняться в обычном браузерном наборе и исключаются только из профилирования; причины приведены в отчёте покрытия.

## Поддержка карты

Обновляйте tests/feature-map.json при добавлении, переименовании или удалении тестовых файлов и браузерных сценариев. Затем выполните npm run test:feature-map:write и npm run test:feature-map.
