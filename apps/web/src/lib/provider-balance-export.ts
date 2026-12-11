import { getBalanceReport } from './balance-export';
import { downloadPdfBlob } from './pdf-download';
import type { ProviderBalanceIdentity } from './provider-balance-pdf';

export async function exportProviderBalancePdf(provider: ProviderBalanceIdentity) {
  const [report, pdf] = await Promise.all([
    getBalanceReport({ report: 'providers', providerId: provider.providerId }),
    import('./provider-balance-pdf'),
  ]);
  const blob = await pdf.createProviderBalancePdf(report, provider);
  downloadPdfBlob(blob, pdf.providerBalancePdfFilename(report));
}
