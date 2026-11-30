export const officeMessageSelect = {
  id: true,
  text: true,
  actorName: true,
  status: true,
  error: true,
  createdAt: true,
  sentAt: true,
  deliveredAt: true,
  readAt: true,
  type: true,
  mediaId: true,
  mediaFilename: true,
  mimeType: true,
} as const;
export function presentOfficeMessage<T extends { mediaId?: string | null }>(
  row: T,
) {
  const { mediaId, ...safe } = row;
  return { ...safe, mediaAvailable: !!mediaId };
}
