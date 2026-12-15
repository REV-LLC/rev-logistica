import { apiBlob } from '@/lib/api';
import { downloadPdfBlob } from '@/lib/pdf-download';

/** Corrected remissions always use the versioned official PDF, including its audit note. */
export async function downloadRemissionCorrectionPdf(fileId: string | null | undefined, consecutive?: string | null, previous = false) {
  if (!fileId) throw new Error('No se pudo obtener el PDF oficial de la corrección. Actualiza el documento o consulta su historial.');
  const blob = await apiBlob(`/files/${encodeURIComponent(fileId)}/download`);
  const number = (consecutive || 'remision').replace(/[^a-zA-Z0-9_-]+/g, '-');
  downloadPdfBlob(blob, `${number}-${previous ? 'anterior' : 'corregida'}.pdf`);
}
