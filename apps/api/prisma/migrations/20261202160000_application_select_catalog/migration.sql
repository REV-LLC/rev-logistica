-- Initial values only. Existing administrator configuration is preserved.
INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder")
VALUES
(gen_random_uuid()::text, 'EQUIPMENT_FUELS', 'GASOLINA', 'Gasolina', 10),
(gen_random_uuid()::text, 'EQUIPMENT_FUELS', 'DIESEL', 'Diésel', 20),
(gen_random_uuid()::text, 'EQUIPMENT_FUELS', 'ELECTRICO', 'Eléctrico', 30),
(gen_random_uuid()::text, 'EQUIPMENT_SIZES', 'EXTRA PEQUEÑO', 'EXTRA PEQUEÑO', 10),
(gen_random_uuid()::text, 'EQUIPMENT_SIZES', 'PEQUEÑO', 'PEQUEÑO', 20),
(gen_random_uuid()::text, 'EQUIPMENT_SIZES', 'MEDIANO', 'MEDIANO', 30),
(gen_random_uuid()::text, 'EQUIPMENT_SIZES', 'GRANDE', 'GRANDE', 40),
(gen_random_uuid()::text, 'EQUIPMENT_SIZES', 'EXTRA GRANDE', 'EXTRA GRANDE', 50),
(gen_random_uuid()::text, 'SERIAL_ASSET_BRANDS', 'BOBCAT', 'BOBCAT', 10),
(gen_random_uuid()::text, 'SERIAL_ASSET_BRANDS', 'BOSCH', 'BOSCH', 20),
(gen_random_uuid()::text, 'SERIAL_ASSET_BRANDS', 'CATERPILLAR', 'CATERPILLAR', 30),
(gen_random_uuid()::text, 'SERIAL_ASSET_BRANDS', 'DEWALT', 'DEWALT', 40),
(gen_random_uuid()::text, 'SERIAL_ASSET_BRANDS', 'GENIE', 'GENIE', 50),
(gen_random_uuid()::text, 'SERIAL_ASSET_BRANDS', 'HILTI', 'HILTI', 60),
(gen_random_uuid()::text, 'SERIAL_ASSET_BRANDS', 'HONDA', 'HONDA', 70),
(gen_random_uuid()::text, 'SERIAL_ASSET_BRANDS', 'JLG', 'JLG', 80),
(gen_random_uuid()::text, 'SERIAL_ASSET_BRANDS', 'MAKITA', 'MAKITA', 90),
(gen_random_uuid()::text, 'SERIAL_ASSET_BRANDS', 'WACKER NEUSON', 'WACKER NEUSON', 100),
(gen_random_uuid()::text, 'MAINTENANCE_WORKS', 'Cambio de filtro de aire', 'Cambio de filtro de aire', 10),
(gen_random_uuid()::text, 'MAINTENANCE_WORKS', 'Cambio de filtro de aceite', 'Cambio de filtro de aceite', 20),
(gen_random_uuid()::text, 'MAINTENANCE_WORKS', 'Cambio de filtro de combustible', 'Cambio de filtro de combustible', 30),
(gen_random_uuid()::text, 'MAINTENANCE_WORKS', 'Cambio de aceite hidráulico', 'Cambio de aceite hidráulico', 40),
(gen_random_uuid()::text, 'MAINTENANCE_WORKS', 'Cambio de aceite de motor', 'Cambio de aceite de motor', 50),
(gen_random_uuid()::text, 'MAINTENANCE_WORKS', 'Cambio de pastillas', 'Cambio de pastillas', 60),
(gen_random_uuid()::text, 'MAINTENANCE_WORKS', 'Cambio de discos de freno', 'Cambio de discos de freno', 70),
(gen_random_uuid()::text, 'MAINTENANCE_WORKS', 'Cambio de frenos', 'Cambio de frenos', 80),
(gen_random_uuid()::text, 'MAINTENANCE_WORKS', 'Alineación y balanceo', 'Alineación y balanceo', 90),
(gen_random_uuid()::text, 'MAINTENANCE_WORKS', 'Cambio de batería', 'Cambio de batería', 100),
(gen_random_uuid()::text, 'MAINTENANCE_WORKS', 'Cambio de llantas', 'Cambio de llantas', 110),
(gen_random_uuid()::text, 'MAINTENANCE_WORKS', 'Cambio de zapatos', 'Cambio de zapatos', 120),
(gen_random_uuid()::text, 'MAINTENANCE_WORKS', 'Cambio de correas', 'Cambio de correas', 130),
(gen_random_uuid()::text, 'MAINTENANCE_WORKS', 'Otro', 'Otro', 140),
(gen_random_uuid()::text, 'HYDRAULIC_OILS', 'AW68', 'AW68', 10),
(gen_random_uuid()::text, 'HYDRAULIC_OILS', 'ISO68', 'ISO68', 20),
(gen_random_uuid()::text, 'VEHICLE_TYPES', 'CAMION/CAMIONETA', 'CAMION/CAMIONETA', 10),
(gen_random_uuid()::text, 'VEHICLE_TYPES', 'AUTOMOVIL', 'AUTOMOVIL', 20),
(gen_random_uuid()::text, 'VEHICLE_TYPES', 'MOTO', 'MOTO', 30),
(gen_random_uuid()::text, 'VEHICLE_TYPES', 'GRUA', 'GRUA', 40),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '1,0', '1 tonelada', 10),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '1,1', '1.1 toneladas', 20),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '1,2', '1.2 toneladas', 30),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '1,3', '1.3 toneladas', 40),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '1,4', '1.4 toneladas', 50),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '1,5', '1.5 toneladas', 60),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '1,6', '1.6 toneladas', 70),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '1,7', '1.7 toneladas', 80),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '1,8', '1.8 toneladas', 90),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '1,9', '1.9 toneladas', 100),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '2,0', '2 toneladas', 110),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '2,1', '2.1 toneladas', 120),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '2,2', '2.2 toneladas', 130),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '2,3', '2.3 toneladas', 140),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '2,4', '2.4 toneladas', 150),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '2,5', '2.5 toneladas', 160),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '2,6', '2.6 toneladas', 170),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '2,7', '2.7 toneladas', 180),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '2,8', '2.8 toneladas', 190),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '2,9', '2.9 toneladas', 200),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '3,0', '3 toneladas', 210),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '3,1', '3.1 toneladas', 220),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '3,2', '3.2 toneladas', 230),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '3,3', '3.3 toneladas', 240),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '3,4', '3.4 toneladas', 250),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '3,5', '3.5 toneladas', 260),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '3,6', '3.6 toneladas', 270),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '3,7', '3.7 toneladas', 280),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '3,8', '3.8 toneladas', 290),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '3,9', '3.9 toneladas', 300),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '4,0', '4 toneladas', 310),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '4,1', '4.1 toneladas', 320),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '4,2', '4.2 toneladas', 330),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '4,3', '4.3 toneladas', 340),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '4,4', '4.4 toneladas', 350),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '4,5', '4.5 toneladas', 360),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '4,6', '4.6 toneladas', 370),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '4,7', '4.7 toneladas', 380),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '4,8', '4.8 toneladas', 390),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '4,9', '4.9 toneladas', 400),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '5,0', '5 toneladas', 410),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '5,1', '5.1 toneladas', 420),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '5,2', '5.2 toneladas', 430),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '5,3', '5.3 toneladas', 440),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '5,4', '5.4 toneladas', 450),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '5,5', '5.5 toneladas', 460),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '5,6', '5.6 toneladas', 470),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '5,7', '5.7 toneladas', 480),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '5,8', '5.8 toneladas', 490),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '5,9', '5.9 toneladas', 500),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '6,0', '6 toneladas', 510),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '6,1', '6.1 toneladas', 520),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '6,2', '6.2 toneladas', 530),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '6,3', '6.3 toneladas', 540),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '6,4', '6.4 toneladas', 550),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '6,5', '6.5 toneladas', 560),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '6,6', '6.6 toneladas', 570),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '6,7', '6.7 toneladas', 580),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '6,8', '6.8 toneladas', 590),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '6,9', '6.9 toneladas', 600),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '7,0', '7 toneladas', 610),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '7,1', '7.1 toneladas', 620),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '7,2', '7.2 toneladas', 630),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '7,3', '7.3 toneladas', 640),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '7,4', '7.4 toneladas', 650),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '7,5', '7.5 toneladas', 660),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '7,6', '7.6 toneladas', 670),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '7,7', '7.7 toneladas', 680),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '7,8', '7.8 toneladas', 690),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '7,9', '7.9 toneladas', 700),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '8,0', '8 toneladas', 710),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '8,1', '8.1 toneladas', 720),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '8,2', '8.2 toneladas', 730),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '8,3', '8.3 toneladas', 740),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '8,4', '8.4 toneladas', 750),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '8,5', '8.5 toneladas', 760),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '8,6', '8.6 toneladas', 770),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '8,7', '8.7 toneladas', 780),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '8,8', '8.8 toneladas', 790),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '8,9', '8.9 toneladas', 800),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '9,0', '9 toneladas', 810),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '9,1', '9.1 toneladas', 820),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '9,2', '9.2 toneladas', 830),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '9,3', '9.3 toneladas', 840),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '9,4', '9.4 toneladas', 850),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '9,5', '9.5 toneladas', 860),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '9,6', '9.6 toneladas', 870),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '9,7', '9.7 toneladas', 880),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '9,8', '9.8 toneladas', 890),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '9,9', '9.9 toneladas', 900),
(gen_random_uuid()::text, 'VEHICLE_CAPACITIES', '10,0', '10 toneladas', 910),
(gen_random_uuid()::text, 'CONTACT_TYPES', 'GENERAL', 'General', 10),
(gen_random_uuid()::text, 'CONTACT_TYPES', 'BILLING', 'Facturación', 20),
(gen_random_uuid()::text, 'CONTACT_TYPES', 'INFORMATION', 'Información', 30),
(gen_random_uuid()::text, 'CONTACT_TYPES', 'COMMERCIAL', 'Comercial', 40),
(gen_random_uuid()::text, 'CONTACT_TYPES', 'COLLECTIONS', 'Cartera', 50),
(gen_random_uuid()::text, 'CONTACT_TYPES', 'OTHER', 'Otro', 60),
(gen_random_uuid()::text, 'ANNEX_CHARGE_TYPES', 'REPAIR', 'Reparación', 10),
(gen_random_uuid()::text, 'ANNEX_CHARGE_TYPES', 'REPLACEMENT', 'Reposición', 20),
(gen_random_uuid()::text, 'ANNEX_ROW_FILTERS', 'all', 'Todos', 10),
(gen_random_uuid()::text, 'ANNEX_ROW_FILTERS', 'rentals', 'Por día', 20),
(gen_random_uuid()::text, 'ANNEX_ROW_FILTERS', 'machineDays', 'Por hora', 30),
(gen_random_uuid()::text, 'TRANSPORT_DIRECTIONS', 'outbound', 'Ida', 10),
(gen_random_uuid()::text, 'TRANSPORT_DIRECTIONS', 'return', 'Regreso', 20),
(gen_random_uuid()::text, 'REMINDER_HOURS', '0', '00:00', 10),
(gen_random_uuid()::text, 'REMINDER_HOURS', '1', '01:00', 20),
(gen_random_uuid()::text, 'REMINDER_HOURS', '2', '02:00', 30),
(gen_random_uuid()::text, 'REMINDER_HOURS', '3', '03:00', 40),
(gen_random_uuid()::text, 'REMINDER_HOURS', '4', '04:00', 50),
(gen_random_uuid()::text, 'REMINDER_HOURS', '5', '05:00', 60),
(gen_random_uuid()::text, 'REMINDER_HOURS', '6', '06:00', 70),
(gen_random_uuid()::text, 'REMINDER_HOURS', '7', '07:00', 80),
(gen_random_uuid()::text, 'REMINDER_HOURS', '8', '08:00', 90),
(gen_random_uuid()::text, 'REMINDER_HOURS', '9', '09:00', 100),
(gen_random_uuid()::text, 'REMINDER_HOURS', '10', '10:00', 110),
(gen_random_uuid()::text, 'REMINDER_HOURS', '11', '11:00', 120),
(gen_random_uuid()::text, 'REMINDER_HOURS', '12', '12:00', 130),
(gen_random_uuid()::text, 'REMINDER_HOURS', '13', '13:00', 140),
(gen_random_uuid()::text, 'REMINDER_HOURS', '14', '14:00', 150),
(gen_random_uuid()::text, 'REMINDER_HOURS', '15', '15:00', 160),
(gen_random_uuid()::text, 'REMINDER_HOURS', '16', '16:00', 170),
(gen_random_uuid()::text, 'REMINDER_HOURS', '17', '17:00', 180),
(gen_random_uuid()::text, 'REMINDER_HOURS', '18', '18:00', 190),
(gen_random_uuid()::text, 'REMINDER_HOURS', '19', '19:00', 200),
(gen_random_uuid()::text, 'REMINDER_HOURS', '20', '20:00', 210),
(gen_random_uuid()::text, 'REMINDER_HOURS', '21', '21:00', 220),
(gen_random_uuid()::text, 'REMINDER_HOURS', '22', '22:00', 230),
(gen_random_uuid()::text, 'REMINDER_HOURS', '23', '23:00', 240),
(gen_random_uuid()::text, 'INVOICE_PREFIXES', 'FE', 'FE', 10),
(gen_random_uuid()::text, 'INVOICE_PREFIXES', 'FV', 'FV', 20),
(gen_random_uuid()::text, 'INVOICE_PREFIXES', 'NC', 'NC', 30),
(gen_random_uuid()::text, 'INVOICE_PREFIXES', 'ND', 'ND', 40),
(gen_random_uuid()::text, 'INVOICE_PREFIXES', 'Otro', 'Otro', 50),
(gen_random_uuid()::text, 'MACHINE_DAY_STATES', 'PENDING', 'Pendiente de confirmar', 10),
(gen_random_uuid()::text, 'MACHINE_DAY_STATES', 'NO_WORK', 'No hubo trabajo', 20),
(gen_random_uuid()::text, 'MACHINE_DAY_STATES', 'REPORTED', 'Hay reporte', 30),
(gen_random_uuid()::text, 'CUSTOMER_STATUS_FILTERS', 'active', 'Activos', 10),
(gen_random_uuid()::text, 'CUSTOMER_STATUS_FILTERS', 'inactive', 'Inactivos', 20),
(gen_random_uuid()::text, 'IDENTIFICATION_TYPES', 'NIT', 'NIT', 10),
(gen_random_uuid()::text, 'IDENTIFICATION_TYPES', 'CC', 'CC', 20),
(gen_random_uuid()::text, 'CALENDAR_MONTHS', '01', 'Enero', 10),
(gen_random_uuid()::text, 'CALENDAR_MONTHS', '02', 'Febrero', 20),
(gen_random_uuid()::text, 'CALENDAR_MONTHS', '03', 'Marzo', 30),
(gen_random_uuid()::text, 'CALENDAR_MONTHS', '04', 'Abril', 40),
(gen_random_uuid()::text, 'CALENDAR_MONTHS', '05', 'Mayo', 50),
(gen_random_uuid()::text, 'CALENDAR_MONTHS', '06', 'Junio', 60),
(gen_random_uuid()::text, 'CALENDAR_MONTHS', '07', 'Julio', 70),
(gen_random_uuid()::text, 'CALENDAR_MONTHS', '08', 'Agosto', 80),
(gen_random_uuid()::text, 'CALENDAR_MONTHS', '09', 'Septiembre', 90),
(gen_random_uuid()::text, 'CALENDAR_MONTHS', '10', 'Octubre', 100),
(gen_random_uuid()::text, 'CALENDAR_MONTHS', '11', 'Noviembre', 110),
(gen_random_uuid()::text, 'CALENDAR_MONTHS', '12', 'Diciembre', 120),
(gen_random_uuid()::text, 'ATTENDANCE_PERIODS', 'today', 'Hoy', 10),
(gen_random_uuid()::text, 'ATTENDANCE_PERIODS', 'last15', 'Últimos 15 días', 20),
(gen_random_uuid()::text, 'ATTENDANCE_PERIODS', 'week', 'Esta semana', 30),
(gen_random_uuid()::text, 'ATTENDANCE_PERIODS', 'month', 'Este mes', 40),
(gen_random_uuid()::text, 'ATTENDANCE_PERIODS', 'custom', 'Elegir fechas', 50),
(gen_random_uuid()::text, 'ATTENDANCE_PROFILES', 'operators', 'Operarios', 10),
(gen_random_uuid()::text, 'ATTENDANCE_PROFILES', 'drivers', 'Conductores', 20),
(gen_random_uuid()::text, 'ATTENDANCE_PROFILES', 'office', 'Oficina y administración', 30),
(gen_random_uuid()::text, 'ATTENDANCE_PROFILES', 'others', 'Otros perfiles', 40),
(gen_random_uuid()::text, 'ATTENDANCE_PROFILES', 'all', 'Todos los perfiles', 50),
(gen_random_uuid()::text, 'ATTENDANCE_STATUS_FILTERS', 'all', 'Todos', 10),
(gen_random_uuid()::text, 'ATTENDANCE_STATUS_FILTERS', 'open', 'Con salida pendiente', 20),
(gen_random_uuid()::text, 'ATTENDANCE_STATUS_FILTERS', 'pending', 'Con revisión pendiente', 30),
(gen_random_uuid()::text, 'ATTENDANCE_PUNCH_TYPES', 'CHECK_IN', 'Entradas', 10),
(gen_random_uuid()::text, 'ATTENDANCE_PUNCH_TYPES', 'CHECK_OUT', 'Salidas', 20),
(gen_random_uuid()::text, 'PAYROLL_HALVES', 'FIRST', 'Del 1 al 15', 10),
(gen_random_uuid()::text, 'PAYROLL_HALVES', 'SECOND', 'Del 16 a fin de mes', 20),
(gen_random_uuid()::text, 'PAYROLL_REGIMES', 'STANDARD', 'Régimen general: salud 4% y pensión 4%', 10),
(gen_random_uuid()::text, 'PAYROLL_REGIMES', 'REVIEW_REQUIRED', 'Requiere revisión: régimen o condiciones especiales', 20),
(gen_random_uuid()::text, 'FORMWORK_COMPATIBILITY', '20', '20 LB', 10),
(gen_random_uuid()::text, 'FORMWORK_COMPATIBILITY', '30', '30 LB', 20),
(gen_random_uuid()::text, 'FORMWORK_COMPATIBILITY', '40', '40 LB', 30),
(gen_random_uuid()::text, 'FORMWORK_COMPATIBILITY', '60', '60 LB', 40),
(gen_random_uuid()::text, 'FORMWORK_COMPATIBILITY', '90', '90 LB', 50),
(gen_random_uuid()::text, 'NOTIFICATION_CHANNEL_FILTERS', 'ALL', 'Todos los canales', 10),
(gen_random_uuid()::text, 'NOTIFICATION_CHANNEL_FILTERS', 'EMAIL', 'Correo', 20),
(gen_random_uuid()::text, 'NOTIFICATION_CHANNEL_FILTERS', 'WHATSAPP', 'WhatsApp', 30),
(gen_random_uuid()::text, 'NOTIFICATION_STATUS_FILTERS', 'ALL', 'Todos los estados', 10),
(gen_random_uuid()::text, 'NOTIFICATION_STATUS_FILTERS', 'SENT', 'Enviado', 20),
(gen_random_uuid()::text, 'NOTIFICATION_STATUS_FILTERS', 'FAILED', 'Falló', 30),
(gen_random_uuid()::text, 'NOTIFICATION_STATUS_FILTERS', 'SENDING', 'Enviando', 40),
(gen_random_uuid()::text, 'NOTIFICATION_STATUS_FILTERS', 'PENDING', 'Pendiente', 50),
(gen_random_uuid()::text, 'PROVIDER_STATUS_FILTERS', 'ALL', 'Todos los estados', 10),
(gen_random_uuid()::text, 'PROVIDER_STATUS_FILTERS', 'ACTIVE', 'Activos', 20),
(gen_random_uuid()::text, 'PROVIDER_STATUS_FILTERS', 'INACTIVE', 'Inactivos', 30),
(gen_random_uuid()::text, 'TASK_STATES', 'OPEN', 'Abierta', 10),
(gen_random_uuid()::text, 'TASK_STATES', 'DOING', 'En curso', 20),
(gen_random_uuid()::text, 'TASK_PRIORITIES', 'LOW', 'Baja', 10),
(gen_random_uuid()::text, 'TASK_PRIORITIES', 'MEDIUM', 'Media', 20),
(gen_random_uuid()::text, 'TASK_PRIORITIES', 'HIGH', 'Alta', 30),
(gen_random_uuid()::text, 'TASK_TIME_UNITS', 'MINUTES', 'Minutos', 10),
(gen_random_uuid()::text, 'TASK_TIME_UNITS', 'HOURS', 'Horas', 20),
(gen_random_uuid()::text, 'TASK_TIME_UNITS', 'DAYS', 'Días', 30),
(gen_random_uuid()::text, 'TASK_TIME_UNITS', 'WEEKS', 'Semanas', 40),
(gen_random_uuid()::text, 'TASK_TIME_UNITS', 'MONTHS', 'Meses', 50),
(gen_random_uuid()::text, 'WORKSITE_STATUS_FILTERS', 'active', 'Activas', 10),
(gen_random_uuid()::text, 'WORKSITE_STATUS_FILTERS', 'inactive', 'Inactivas', 20),
(gen_random_uuid()::text, 'CHARGE_TYPES', 'DAY', 'Por día', 10),
(gen_random_uuid()::text, 'CHARGE_TYPES', 'HOUR', 'Por hora', 20),
(gen_random_uuid()::text, 'EMPLOYEE_ROLES', 'DRIVER', 'Conductor', 10),
(gen_random_uuid()::text, 'EMPLOYEE_ROLES', 'OPERATOR', 'Operador de horómetro', 20),
(gen_random_uuid()::text, 'EMPLOYEE_ROLES', 'HEAVY_MACHINERY_OPERATOR', 'Operario maquinaria amarilla', 30),
(gen_random_uuid()::text, 'EMPLOYEE_ROLES', 'MACHINIST', 'Machinero', 40),
(gen_random_uuid()::text, 'EMPLOYEE_ROLES', 'OFFICE', 'Oficina', 50),
(gen_random_uuid()::text, 'EMPLOYEE_ROLES', 'MANAGER', 'Gerente', 60),
(gen_random_uuid()::text, 'EMPLOYEE_ROLES', 'OPERATIONS_MANAGER', 'Jefe operaciones', 70),
(gen_random_uuid()::text, 'EMPLOYEE_ROLES', 'MECHANIC', 'Mecánico', 80),
(gen_random_uuid()::text, 'EMPLOYEE_ROLES', 'WAREHOUSE_KEEPER', 'Bodeguero', 90),
(gen_random_uuid()::text, 'EMPLOYEE_ROLES', 'OTHER', 'Otro', 100),
(gen_random_uuid()::text, 'RENTAL_QUANTITY_BASES', 'UNIT', 'Unidad × día', 10),
(gen_random_uuid()::text, 'RENTAL_QUANTITY_BASES', 'AREA_M2', 'm² × día', 20),
(gen_random_uuid()::text, 'WAREHOUSE_STATUS_FILTERS', 'ALL', 'Todas', 10),
(gen_random_uuid()::text, 'WAREHOUSE_STATUS_FILTERS', 'ACTIVE', 'Activas', 20),
(gen_random_uuid()::text, 'WAREHOUSE_STATUS_FILTERS', 'INACTIVE', 'Inactivas', 30),
(gen_random_uuid()::text, 'WAREHOUSE_TYPES', 'OWN', 'Propia', 10),
(gen_random_uuid()::text, 'WAREHOUSE_TYPES', 'ALLY', 'Aliada', 20),
(gen_random_uuid()::text, 'ACTIVE_STATES', 'true', 'Activa', 10),
(gen_random_uuid()::text, 'ACTIVE_STATES', 'false', 'Inactiva', 20),
(gen_random_uuid()::text, 'COMMERCIAL_QUANTITY_UNITS', 'DAY', 'Días del alquiler', 10),
(gen_random_uuid()::text, 'COMMERCIAL_QUANTITY_UNITS', 'HOUR', 'Horas reportadas', 20),
(gen_random_uuid()::text, 'COMMERCIAL_QUANTITY_UNITS', 'METER', 'Metros reportados', 30),
(gen_random_uuid()::text, 'COMMERCIAL_RATE_SOURCES', 'FIXED', 'Precio de esta combinación', 10),
(gen_random_uuid()::text, 'COMMERCIAL_RATE_SOURCES', 'CATALOG', 'Precio del catálogo (mismo cálculo)', 20),
(gen_random_uuid()::text, 'COMMERCIAL_PRESENCE_CONDITIONS', 'PRESENT', 'Va con el equipo', 10),
(gen_random_uuid()::text, 'COMMERCIAL_PRESENCE_CONDITIONS', 'ABSENT', 'No va con el equipo', 20),
(gen_random_uuid()::text, 'COMMERCIAL_PRICING_MODES', 'INCLUDED', 'Tarifa $0 en este conjunto', 10),
(gen_random_uuid()::text, 'COMMERCIAL_PRICING_MODES', 'INDEPENDENT', 'Tarifa propia del elemento', 20),
(gen_random_uuid()::text, 'OWNERSHIP_FILTERS', 'ALL', 'Propio y de proveedores', 10),
(gen_random_uuid()::text, 'OWNERSHIP_FILTERS', 'INTERNAL', 'Solo propio', 20),
(gen_random_uuid()::text, 'OWNERSHIP_FILTERS', 'PROVIDER', 'Solo de proveedores', 30),
(gen_random_uuid()::text, 'AFFILIATION_TYPES', 'EPS', 'EPS', 10),
(gen_random_uuid()::text, 'AFFILIATION_TYPES', 'ARL', 'ARL', 20),
(gen_random_uuid()::text, 'IMPLEMENT_CONTROL_TYPES', 'INDIVIDUAL', 'Una pieza identificada', 10),
(gen_random_uuid()::text, 'IMPLEMENT_CONTROL_TYPES', 'RETURNABLE', 'Por cantidad, se devuelve', 20),
(gen_random_uuid()::text, 'IMPLEMENT_CONTROL_TYPES', 'CONSUMABLE', 'Por cantidad, se consume', 30),
(gen_random_uuid()::text, 'IMPLEMENT_COMPATIBILITY_SCOPES', 'PARENT', 'Este equipo', 10),
(gen_random_uuid()::text, 'IMPLEMENT_COMPATIBILITY_SCOPES', 'SUBFAMILY', 'Equipos de esta subfamilia', 20),
(gen_random_uuid()::text, 'IMPLEMENT_COMPATIBILITY_SCOPES', 'FAMILY', 'Equipos de esta familia', 30),
(gen_random_uuid()::text, 'EXISTING_PART_SOURCES', 'parts', 'Implementos anteriores', 10),
(gen_random_uuid()::text, 'EXISTING_PART_SOURCES', 'assets', 'Unidades individuales', 20),
(gen_random_uuid()::text, 'EXISTING_PART_SOURCES', 'bulk', 'Implementos por cantidad', 30),
(gen_random_uuid()::text, 'IMPLEMENT_CONTROL_TYPES', 'INDIVIDUAL', 'Unidad individual', 10),
(gen_random_uuid()::text, 'IMPLEMENT_CONTROL_TYPES', 'RETURNABLE', 'Por cantidad · Se devuelve', 20),
(gen_random_uuid()::text, 'IMPLEMENT_CONTROL_TYPES', 'CONSUMABLE', 'Por cantidad · Se consume', 30),
(gen_random_uuid()::text, 'BULK_IMPLEMENT_TYPES', 'MATERIAL', 'Material', 10),
(gen_random_uuid()::text, 'BULK_IMPLEMENT_TYPES', 'RETURNABLE', 'Implemento retornable', 20),
(gen_random_uuid()::text, 'BULK_IMPLEMENT_TYPES', 'CONSUMABLE', 'Implemento consumible', 30),
(gen_random_uuid()::text, 'JOURNEY_PERIODS', 'today', 'Hoy', 10),
(gen_random_uuid()::text, 'JOURNEY_PERIODS', '1', 'Última hora', 20),
(gen_random_uuid()::text, 'JOURNEY_PERIODS', '3', 'Últimas 3 horas', 30),
(gen_random_uuid()::text, 'JOURNEY_PERIODS', 'date', 'Elegir fecha', 40),
(gen_random_uuid()::text, 'DELIVERY_MOTOR_TYPES', 'ELECTRICO', 'Eléctrico', 10),
(gen_random_uuid()::text, 'DELIVERY_MOTOR_TYPES', 'GASOLINA', 'Gasolina', 20)
ON CONFLICT ("groupKey", "value") DO NOTHING;

INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder") VALUES
(gen_random_uuid()::text, 'WEIGHT_UNITS', 'KG', 'KG', 10),
(gen_random_uuid()::text, 'WEIGHT_UNITS', 'TON', 'TON', 20)
ON CONFLICT ("groupKey", "value") DO NOTHING;

INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder") VALUES
(gen_random_uuid()::text, 'ACCOUNT_ROLES', 'EMPLOYEE', 'Empleado (solo asistencia)', 10),
(gen_random_uuid()::text, 'ACCOUNT_ROLES', 'ADMIN', 'Admin', 20),
(gen_random_uuid()::text, 'ACCOUNT_ROLES', 'OFFICE', 'Oficina', 30),
(gen_random_uuid()::text, 'ACCOUNT_ROLES', 'DRIVER', 'Conductor', 40),
(gen_random_uuid()::text, 'ACCOUNT_ROLES', 'OPERATOR', 'Operario', 50)
ON CONFLICT ("groupKey", "value") DO NOTHING;

INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder") VALUES
(gen_random_uuid()::text, 'ATTENDANCE_REVIEW_STATES', 'VERIFIED', 'Verificada', 10),
(gen_random_uuid()::text, 'ATTENDANCE_REVIEW_STATES', 'PENDING', 'Pendiente de revisión', 20),
(gen_random_uuid()::text, 'ATTENDANCE_REVIEW_STATES', 'APPROVED', 'Aprobada por oficina', 30),
(gen_random_uuid()::text, 'ATTENDANCE_REVIEW_STATES', 'REJECTED', 'Rechazada por oficina', 40)
ON CONFLICT ("groupKey", "value") DO NOTHING;

INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder") VALUES
(gen_random_uuid()::text, 'JACK_REFERENCES', 'GATO EXTRA CORTO (1.00 M)', 'EXTRA CORTO · 1.00 M', 10),
(gen_random_uuid()::text, 'JACK_REFERENCES', 'GATO CORTO (2.00 M)', 'CORTO · 2.00 M', 20),
(gen_random_uuid()::text, 'JACK_REFERENCES', 'GATO MEDIANO (3.00 M)', 'MEDIANO · 3.00 M', 30),
(gen_random_uuid()::text, 'JACK_REFERENCES', 'GATO LARGO (4.00 M)', 'LARGO · 4.00 M', 40),
(gen_random_uuid()::text, 'JACK_REFERENCES', 'GATO EXTRA LARGO (6.00 M)', 'EXTRA LARGO · 6.00 M', 50)
ON CONFLICT ("groupKey", "value") DO NOTHING;

INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder") VALUES
(gen_random_uuid()::text, 'MOVEMENT_TYPES', 'OUT', 'Salida', 10),
(gen_random_uuid()::text, 'MOVEMENT_TYPES', 'IN', 'Entrada', 20),
(gen_random_uuid()::text, 'MOVEMENT_TYPES', 'TRANSIT', 'En tránsito', 30),
(gen_random_uuid()::text, 'MOVEMENT_TYPES', 'ON_SITE', 'En obra', 40),
(gen_random_uuid()::text, 'MOVEMENT_TYPES', 'ADJUST', 'Ajuste', 50),
(gen_random_uuid()::text, 'MOVEMENT_TYPES', 'LOSS', 'Pérdida / baja en obra', 60)
ON CONFLICT ("groupKey", "value") DO NOTHING;

INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder") VALUES
(gen_random_uuid()::text, 'MOVEMENT_FILTERS', 'ALL', 'Todos los movimientos', 10),
(gen_random_uuid()::text, 'MOVEMENT_FILTERS', 'OUT', 'Salida', 20),
(gen_random_uuid()::text, 'MOVEMENT_FILTERS', 'IN', 'Entrada', 30),
(gen_random_uuid()::text, 'MOVEMENT_FILTERS', 'TRANSIT', 'En tránsito', 40),
(gen_random_uuid()::text, 'MOVEMENT_FILTERS', 'ON_SITE', 'En obra', 50),
(gen_random_uuid()::text, 'MOVEMENT_FILTERS', 'ADJUST', 'Ajuste', 60),
(gen_random_uuid()::text, 'MOVEMENT_FILTERS', 'LOSS', 'Pérdida / baja en obra', 70)
ON CONFLICT ("groupKey", "value") DO NOTHING;

INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder") VALUES
(gen_random_uuid()::text, 'LEDGER_DATE_RANGES', '7', 'Últimos 7 días', 10),
(gen_random_uuid()::text, 'LEDGER_DATE_RANGES', '30', 'Últimos 30 días', 20),
(gen_random_uuid()::text, 'LEDGER_DATE_RANGES', '90', 'Últimos 90 días', 30),
(gen_random_uuid()::text, 'LEDGER_DATE_RANGES', 'all', 'Todo el historial', 40),
(gen_random_uuid()::text, 'LEDGER_DATE_RANGES', 'custom', 'Fechas personalizadas', 50)
ON CONFLICT ("groupKey", "value") DO NOTHING;

INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder") VALUES
(gen_random_uuid()::text, 'BALANCE_REPORT_TYPES', 'general', 'Saldo general', 10),
(gen_random_uuid()::text, 'BALANCE_REPORT_TYPES', 'worksites', 'Saldos en obra por cliente', 20),
(gen_random_uuid()::text, 'BALANCE_REPORT_TYPES', 'customers', 'Saldos por cliente', 30),
(gen_random_uuid()::text, 'BALANCE_REPORT_TYPES', 'providers', 'Saldos de proveedores', 40),
(gen_random_uuid()::text, 'BALANCE_REPORT_TYPES', 'warehouses', 'Saldos de bodega', 50)
ON CONFLICT ("groupKey", "value") DO NOTHING;

INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder") VALUES
(gen_random_uuid()::text, 'FILE_CATEGORIES_DOCUMENT', 'PHOTO_EVIDENCE', 'Photo Evidence', 10),
(gen_random_uuid()::text, 'FILE_CATEGORIES_DOCUMENT', 'EVIDENCIA_ENTREGA_PROVEEDOR', 'Evidencia Entrega Proveedor', 20),
(gen_random_uuid()::text, 'FILE_CATEGORIES_DOCUMENT', 'COMPROBANTE_RECEPCION_PROVEEDOR', 'Comprobante Recepcion Proveedor', 30),
(gen_random_uuid()::text, 'FILE_CATEGORIES_DOCUMENT', 'COMPROBANTE_SALIDA_PROVEEDOR', 'Comprobante Salida Proveedor', 40),
(gen_random_uuid()::text, 'FILE_CATEGORIES_DOCUMENT', 'SIGNATURE_RECEIVED', 'Signature Received', 50),
(gen_random_uuid()::text, 'FILE_CATEGORIES_DOCUMENT', 'INTERNAL_SOURCE_DOCUMENT', 'Documento interno de bodega', 60),
(gen_random_uuid()::text, 'FILE_CATEGORIES_DOCUMENT', 'DOCUMENTO', 'Documento', 70),
(gen_random_uuid()::text, 'FILE_CATEGORIES_DOCUMENT', 'FIRMA', 'Firma', 80),
(gen_random_uuid()::text, 'FILE_CATEGORIES_DOCUMENT', 'OTRO', 'Otro', 90)
ON CONFLICT ("groupKey", "value") DO NOTHING;

INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder") VALUES
(gen_random_uuid()::text, 'FILE_CATEGORIES_EMPLOYEE', 'HOJA_VIDA', 'Hoja Vida', 10),
(gen_random_uuid()::text, 'FILE_CATEGORIES_EMPLOYEE', 'CEDULA', 'Cedula', 20),
(gen_random_uuid()::text, 'FILE_CATEGORIES_EMPLOYEE', 'ARL', 'Arl', 30),
(gen_random_uuid()::text, 'FILE_CATEGORIES_EMPLOYEE', 'EPS', 'Eps', 40),
(gen_random_uuid()::text, 'FILE_CATEGORIES_EMPLOYEE', 'PLANILLA', 'Planilla', 50),
(gen_random_uuid()::text, 'FILE_CATEGORIES_EMPLOYEE', 'CURSO_ALTURAS', 'Curso Alturas', 60),
(gen_random_uuid()::text, 'FILE_CATEGORIES_EMPLOYEE', 'CONTRATO', 'Contrato', 70),
(gen_random_uuid()::text, 'FILE_CATEGORIES_EMPLOYEE', 'CERTIFICADO', 'Certificado', 80),
(gen_random_uuid()::text, 'FILE_CATEGORIES_EMPLOYEE', 'OTRO', 'Otro', 90)
ON CONFLICT ("groupKey", "value") DO NOTHING;

INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder") VALUES
(gen_random_uuid()::text, 'FILE_CATEGORIES_VEHICLE', 'TARJETA_PROPIEDAD', 'Tarjeta Propiedad', 10),
(gen_random_uuid()::text, 'FILE_CATEGORIES_VEHICLE', 'SOAT', 'Soat', 20),
(gen_random_uuid()::text, 'FILE_CATEGORIES_VEHICLE', 'SEGURO', 'Seguro', 30),
(gen_random_uuid()::text, 'FILE_CATEGORIES_VEHICLE', 'TECNOMECANICA', 'Tecnomecanica', 40),
(gen_random_uuid()::text, 'FILE_CATEGORIES_VEHICLE', 'CONTRATO', 'Contrato', 50),
(gen_random_uuid()::text, 'FILE_CATEGORIES_VEHICLE', 'MANTENIMIENTO', 'Mantenimiento', 60),
(gen_random_uuid()::text, 'FILE_CATEGORIES_VEHICLE', 'OTRO', 'Otro', 70)
ON CONFLICT ("groupKey", "value") DO NOTHING;

INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder") VALUES
(gen_random_uuid()::text, 'FILE_CATEGORIES_CUSTOMER', 'RUT', 'Rut', 10),
(gen_random_uuid()::text, 'FILE_CATEGORIES_CUSTOMER', 'CAMARA_COMERCIO', 'Camara Comercio', 20),
(gen_random_uuid()::text, 'FILE_CATEGORIES_CUSTOMER', 'REPRESENTANTE_LEGAL', 'Representante Legal', 30),
(gen_random_uuid()::text, 'FILE_CATEGORIES_CUSTOMER', 'CONTRATO', 'Contrato', 40),
(gen_random_uuid()::text, 'FILE_CATEGORIES_CUSTOMER', 'CERTIFICADO', 'Certificado', 50),
(gen_random_uuid()::text, 'FILE_CATEGORIES_CUSTOMER', 'OTRO', 'Otro', 60)
ON CONFLICT ("groupKey", "value") DO NOTHING;

INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder") VALUES
(gen_random_uuid()::text, 'FILE_CATEGORIES_WAREHOUSE', 'GUIA_MOVILIDAD_PROVEEDOR', 'Guia Movilidad Proveedor', 10),
(gen_random_uuid()::text, 'FILE_CATEGORIES_WAREHOUSE', 'OTRO', 'Otro', 20)
ON CONFLICT ("groupKey", "value") DO NOTHING;

INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder") VALUES
(gen_random_uuid()::text, 'FILE_CATEGORIES_SKU', 'PHOTO', 'Photo', 10)
ON CONFLICT ("groupKey", "value") DO NOTHING;

INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder") VALUES
(gen_random_uuid()::text, 'FILE_CATEGORIES_ASSET', 'PHOTO', 'Photo', 10),
(gen_random_uuid()::text, 'FILE_CATEGORIES_ASSET', 'TARJETA_PROPIEDAD', 'Tarjeta Propiedad', 20),
(gen_random_uuid()::text, 'FILE_CATEGORIES_ASSET', 'FICHA_TECNICA', 'Ficha Tecnica', 30),
(gen_random_uuid()::text, 'FILE_CATEGORIES_ASSET', 'MANTENIMIENTO', 'Mantenimiento', 40),
(gen_random_uuid()::text, 'FILE_CATEGORIES_ASSET', 'MANUAL', 'Manual', 50),
(gen_random_uuid()::text, 'FILE_CATEGORIES_ASSET', 'CERTIFICADO', 'Certificado', 60),
(gen_random_uuid()::text, 'FILE_CATEGORIES_ASSET', 'GUIA_MOVILIDAD', 'Guia Movilidad', 70),
(gen_random_uuid()::text, 'FILE_CATEGORIES_ASSET', 'OTRO', 'Otro', 80)
ON CONFLICT ("groupKey", "value") DO NOTHING;

-- Previously appended by the client; now fully managed in the catalog.
INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder")
VALUES (gen_random_uuid()::text, 'BULK_FORMWORK_LINES', 'RINCONERA', 'RINCONERA', 30)
ON CONFLICT ("groupKey", "value") DO NOTHING;

-- Preserve existing brands when replacing the former client-side merge with the catalog.
INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder")
SELECT gen_random_uuid()::text, 'SERIAL_ASSET_BRANDS', upper(trim(brand)), upper(trim(brand)), 1000
FROM "Asset" WHERE brand IS NOT NULL AND trim(brand) <> ''
GROUP BY upper(trim(brand))
ON CONFLICT ("groupKey", "value") DO NOTHING;

INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder") VALUES
(gen_random_uuid()::text, 'TASK_STATUS_FILTERS', 'ALL', 'Todas', 10),
(gen_random_uuid()::text, 'TASK_STATUS_FILTERS', 'OPEN', 'Abierta', 20),
(gen_random_uuid()::text, 'TASK_STATUS_FILTERS', 'DOING', 'En curso', 30)
ON CONFLICT ("groupKey", "value") DO NOTHING;

INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder") VALUES
(gen_random_uuid()::text, 'COMMERCIAL_SCOPES', 'ASSET', 'Solo este equipo', 10),
(gen_random_uuid()::text, 'COMMERCIAL_SCOPES', 'SKU', 'Equipos de esta referencia', 20),
(gen_random_uuid()::text, 'COMMERCIAL_SCOPES', 'FAMILY', 'Equipos de esta familia', 30),
(gen_random_uuid()::text, 'COMMERCIAL_SCOPES', 'ACCESSORY', 'Solo este componente o accesorio', 40)
ON CONFLICT ("groupKey", "value") DO NOTHING;

INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder") VALUES
(gen_random_uuid()::text, 'CHAT_STATUS_FILTERS', 'all', 'Todos los chats', 10),
(gen_random_uuid()::text, 'CHAT_STATUS_FILTERS', 'requests', 'Pedidos recibidos', 20),
(gen_random_uuid()::text, 'CHAT_STATUS_FILTERS', 'unlinked', 'Contactos por registrar', 30),
(gen_random_uuid()::text, 'CHAT_STATUS_FILTERS', 'pending', 'Por revisar', 40),
(gen_random_uuid()::text, 'CHAT_STATUS_FILTERS', 'reviewed', 'Revisados', 50),
(gen_random_uuid()::text, 'CHAT_STATUS_FILTERS', 'paused', 'Bot en pausa', 60)
ON CONFLICT ("groupKey", "value") DO NOTHING;

INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder") VALUES
(gen_random_uuid()::text, 'TABLE_PAGE_SIZES', '10', '10 por página', 10),
(gen_random_uuid()::text, 'TABLE_PAGE_SIZES', '20', '20 por página', 20),
(gen_random_uuid()::text, 'TABLE_PAGE_SIZES', '50', '50 por página', 30)
ON CONFLICT ("groupKey", "value") DO NOTHING;

INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder") VALUES
(gen_random_uuid()::text, 'ANNEX_RATE_RULES', 'inherit', 'Mantener la regla anterior', 10),
(gen_random_uuid()::text, 'ANNEX_RATE_RULES', 'set', 'Fijar precio para esta obra', 20),
(gen_random_uuid()::text, 'ANNEX_RATE_RULES', 'clear', 'Volver a la tarifa habitual del cliente o catálogo', 30)
ON CONFLICT ("groupKey", "value") DO NOTHING;

INSERT INTO "CatalogOption" ("id", "groupKey", "value", "label", "sortOrder") VALUES
(gen_random_uuid()::text, 'ANNEX_AUTOMATIC_RATE_RULES', 'inherit', 'Recordar el último precio editado en la tabla', 10),
(gen_random_uuid()::text, 'ANNEX_AUTOMATIC_RATE_RULES', 'only', 'Solo este corte · conservar la tarifa anterior', 20),
(gen_random_uuid()::text, 'ANNEX_AUTOMATIC_RATE_RULES', 'set', 'Fijar precio para esta obra', 30),
(gen_random_uuid()::text, 'ANNEX_AUTOMATIC_RATE_RULES', 'clear', 'Volver a la tarifa habitual del cliente o catálogo', 40)
ON CONFLICT ("groupKey", "value") DO NOTHING;
