import { apiBlob } from "@/lib/api";
import { downloadPdfBlob } from "@/lib/pdf-download";
export async function downloadWorksiteTransferPdf(
  fileId: string | undefined,
  name: string,
) {
  if (!fileId)
    throw new Error(
      "No se encontró el PDF oficial del traslado. Actualiza el historial de la obra.",
    );
  downloadPdfBlob(
    await apiBlob(`/files/${encodeURIComponent(fileId)}/download`),
    `${name.replace(/[^a-zA-Z0-9_-]/g, "-")}.pdf`,
  );
}
