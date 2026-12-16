import { DEFAULT_WORK_SCHEDULE, WORK_SCHEDULE_KEY } from './work-schedule';

export const APP_SETTING_DEFINITIONS = {
  'pending.guide_alert_hector_user_id': {category:'PENDING',description:'Usuario autenticado de Héctor para avisos de guía vencida (UUID)',defaultValue:''},
  'pending.holiday_calendar': {category:'PENDING',description:'Descansos adicionales al calendario nacional (año y fechas YYYY-MM-DD)',defaultValue:{year:0,dates:[] as string[]}},
  [WORK_SCHEDULE_KEY]: {
    category: 'ATTENDANCE', description: 'Horario semanal de REV en hora de Colombia', defaultValue: DEFAULT_WORK_SCHEDULE,
  },
  'loans.payments_positive': {
    category: 'LOANS', description: 'Mostrar pagos con signo positivo y préstamos con signo negativo; no cambia los saldos', defaultValue: false,
  },
  'branding.service_name': {
    category: 'BRANDING', description: 'Nombre del servicio mostrado en la navegación', defaultValue: 'finge',
    minLength: 1, maxLength: 80,
  },
  'tasks.notify_on_assignment': {
    category: 'TASKS', description: 'Enviar WhatsApp al asignar o reasignar una tarea', defaultValue: true,
  },
  'tasks.due_warning_hours': {
    category: 'TASKS', description: 'Horas de anticipación para avisar el vencimiento de una tarea', defaultValue: 24,
    min: 0, max: 24 * 365,
  },
  'tasks.overdue_repeat_enabled': {
    category: 'TASKS', description: 'Repetir recordatorios de tareas vencidas', defaultValue: true,
  },
  'tasks.overdue_repeat_interval_hours': {
    category: 'TASKS', description: 'Intervalo en horas entre recordatorios de tareas vencidas', defaultValue: 24,
    min: 1, max: 24 * 365,
  },
  'tasks.notify_on_due_date_change': {
    category: 'TASKS', description: 'Avisar cuando cambia la fecha de vencimiento', defaultValue: true,
  },
} as const;

export type AppSettingKey = keyof typeof APP_SETTING_DEFINITIONS;
