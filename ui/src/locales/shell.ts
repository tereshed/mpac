import type { Messages } from '../i18n-types'
export default {
  'Рядом': { en: 'Split view', es: 'Vista dividida' },
  'Терминал слева, файлы справа': { en: 'Terminal on the left, files on the right', es: 'Terminal a la izquierda, archivos a la derecha' },
  'Изменить ширину терминала': { en: 'Resize terminal', es: 'Ajustar ancho del terminal' },
  'Скрыть список файлов': { en: 'Hide file list', es: 'Ocultar lista de archivos' },
  'Показать список файлов': { en: 'Show file list', es: 'Mostrar lista de archivos' },
  "Ввод в терминал": { "en": "Terminal input", "es": "Entrada del terminal" },
  "Команда или текст…": { "en": "Command or text…", "es": "Comando o texto…" },
  "Отправить в терминал": { "en": "Send to terminal", "es": "Enviar al terminal" },
  "Enter — новая строка. «Отправить» передаёт текст в терминал.": { "en": "Enter adds a new line. Send passes the text to the terminal.", "es": "Enter añade una línea. Enviar transmite el texto al terminal." },
  "Терминал без агента": {
    "en": "Terminal without an agent",
    "es": "Terminal sin agente"
  },
  "Произвольная команда": {
    "en": "Custom command",
    "es": "Comando personalizado"
  },
  "Интерактивная оболочка в рабочей папке проекта": {
    "en": "Interactive shell in the project working folder",
    "es": "Shell interactiva en la carpeta de trabajo del proyecto"
  },
  "Команда выполняется вашей оболочкой в рабочей папке проекта": {
    "en": "Command runs in your shell in the project working folder",
    "es": "El comando se ejecuta en tu shell en la carpeta de trabajo del proyecto"
  },
  "Запуск": {
    "en": "Launch",
    "es": "Iniciar"
  },
  "Терминал и команды": {
    "en": "Terminal and commands",
    "es": "Terminal y comandos"
  },
  "AI-агенты": {
    "en": "AI agents",
    "es": "Agentes de IA"
  },
  "Команда запуска": {
    "en": "Launch command",
    "es": "Comando de inicio"
  },
  "Можно использовать аргументы, пайпы и несколько строк. Сессия завершится вместе с командой.": {
    "en": "Arguments, pipes and multiple lines are supported. The session ends when the command exits.",
    "es": "Admite argumentos, tuberías y varias líneas. La sesión termina al finalizar el comando."
  },
  "Системная оболочка": {
    "en": "System shell",
    "es": "Shell del sistema"
  },
  "Откроется интерактивный терминал в выбранной папке. Агент автоматически не запускается.": {
    "en": "Opens an interactive terminal in the selected folder. No agent starts automatically.",
    "es": "Abre un terminal interactivo en la carpeta seleccionada. No inicia ningún agente automáticamente."
  },
  "Команда выполняется вашей оболочкой в выбранной папке.": {
    "en": "Runs the command in your shell in the selected folder.",
    "es": "Ejecuta el comando en tu shell en la carpeta seleccionada."
  },
  "Терминал открыт": {
    "en": "Terminal open",
    "es": "Terminal abierto"
  },
  "Выполняется команда": {
    "en": "Command running",
    "es": "Comando en ejecución"
  },
  "Процесс выполняется без интеграции AI-агента.": {
    "en": "Process runs without an AI agent integration.",
    "es": "El proceso se ejecuta sin integración con un agente de IA."
  },
  "Процесс завершился с ошибкой": {
    "en": "Process failed",
    "es": "El proceso falló"
  },
  "Процесс остановлен": {
    "en": "Process stopped",
    "es": "Proceso detenido"
  },
  "Процесс завершён": {
    "en": "Process exited",
    "es": "Proceso finalizado"
  },
  "Код завершения: {code}": {
    "en": "Exit code: {code}",
    "es": "Código de salida: {code}"
  },
  "Права вашего пользователя": {
    "en": "Your user permissions",
    "es": "Permisos de tu usuario"
  },
  "Это обычный процесс оболочки. Настройки разрешений AI-агента к нему не применяются.": {
    "en": "This is a regular shell process. AI agent permission settings do not apply.",
    "es": "Es un proceso normal de la shell. No se aplican los permisos del agente de IA."
  },
  "Команда доступна только для запуска произвольной команды": {
    "en": "A launch command is only accepted for custom command sessions",
    "es": "Solo se admite un comando de inicio en sesiones de comando personalizado"
  },
  "Обычный терминал не принимает команду запуска": {
    "en": "A plain terminal does not accept a launch command",
    "es": "Un terminal normal no admite un comando de inicio"
  },
  "Введите команду запуска": {
    "en": "Enter a launch command",
    "es": "Introduce un comando de inicio"
  },
  "Команда должна содержать от 1 до 16384 байт без NUL": {
    "en": "The command must contain 1–16384 bytes without NUL",
    "es": "El comando debe tener entre 1 y 16384 bytes sin NUL"
  },
  "Оболочка терминала недоступна": {
    "en": "Terminal shell is unavailable",
    "es": "La shell del terminal no está disponible"
  }
} satisfies Messages
