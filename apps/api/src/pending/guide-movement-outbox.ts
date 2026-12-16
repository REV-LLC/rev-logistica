import { Prisma, Role } from '@prisma/client';
import { normalizeStoredColombianPhone } from '../messaging/colombian-phone';
import { day, shiftDay } from './pending-policy';
export const HECTOR_SETTING = 'pending.guide_alert_hector_user_id';
export const GUIDE_MOVEMENT_EVENT = 'EXPIRED_GUIDE_MOVEMENT';
/** Called only inside a new confirmation transaction; never scans old documents. */
export async function queueExpiredGuideMovement(
  tx: Prisma.TransactionClient,
  documentId: string,
  actorId: string,
) {
  const doc = await tx.document.findUnique({
    where: { id: documentId },
    select: {
      id: true,
      status: true,
      type: true,
      docDate: true,
      consecutive: true,
    },
  });
  if (
    !doc ||
    doc.status !== 'CONFIRMED' ||
    !['REMISSION', 'RETURN'].includes(doc.type)
  )
    return;
  const movements = await tx.stockLedger.findMany({
    where: { refDocumentId: documentId, assetId: { not: null } },
    select: { assetId: true },
  });
  const ids = [
    ...new Set(movements.flatMap((row) => (row.assetId ? [row.assetId] : []))),
  ];
  if (!ids.length) return;
  const assets = await tx.asset.findMany({
    where: { id: { in: ids }, registrationNumber: { not: null } },
    include: {
      sku: true,
      mobilityGuides: {
        where: {
          issuedAt: {
            lt: new Date(`${shiftDay(day(doc.docDate), 1)}T05:00:00Z`),
          },
        },
        orderBy: [{ issuedAt: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
        take: 1,
      },
    },
  });
  const expired = assets.filter(
    (a) =>
      a.mobilityGuides[0] &&
      day(a.mobilityGuides[0].expiresAt) < day(doc.docDate),
  );
  if (!expired.length) return;
  const key = {
    entityType: 'PENDING_GUIDE_MOVEMENT',
    entityId: doc.id,
    eventType: GUIDE_MOVEMENT_EVENT,
  };
  const actor = await tx.user.findUnique({
    where: { id: actorId },
    select: {
      email: true,
      employee: { select: { name: true, lastName: true } },
    },
  });
  const actorLabel = actor?.employee
    ? `${actor.employee.name} ${actor.employee.lastName}`.trim()
    : actor?.email;
  const message = `${doc.type === 'RETURN' ? 'Devolución' : 'Remisión'} ${doc.consecutive ?? doc.id}, fecha física ${day(doc.docDate)}. Equipo con guía vencida: ${expired.map((a) => `${a.sku.name} ${a.publicCode} · matrícula ${a.registrationNumber} · venció ${day(a.mobilityGuides[0].expiresAt)}`).join('; ')}. Confirmó: ${actorLabel || 'usuario autorizado de REV'}.  Revisar la guía antes de movilizar.`;
  const hectorSetting = await tx.appSetting.findUnique({
    where: { key: HECTOR_SETTING },
  });
  const hector =
    typeof hectorSetting?.value === 'string' ? hectorSetting.value : '';
  const users = await tx.user.findMany({
    where: {
      active: true,
      OR: [
        { role: { in: [Role.ADMIN, Role.OFFICE] } },
        ...(hector ? [{ id: hector }] : []),
      ],
    },
    include: { employee: true },
    orderBy: { id: 'asc' },
  });
  const phones = new Set<string>();
  const recipients = users.flatMap((user) => {
    const phone = normalizeStoredColombianPhone(user.employee?.phone);
    if (phone && phones.has(phone)) return [];
    if (phone) phones.add(phone);
    return [{ userId: user.id }];
  });
  await tx.notificationTopic.upsert({
    where: { entityType_entityId_eventType: key },
    create: {
      ...key,
      titleTemplate: 'Movimiento con guía vencida',
      messageTemplate: message,
      recipients: { create: recipients },
    },
    update: {},
  });
}
