import { DEFAULT_SERVICE_NAME } from "./service-brand";
import { documentBranding, type DocumentBranding } from './document-branding';

export type InventoryPdfColumn = { key: string; label: string; width: number; numeric?: boolean };
export type InventoryPdfSection = {
  title?: string;
  description?: string;
  columns: InventoryPdfColumn[];
  rows: Record<string, string | number>[];
  emptyText: string;
};
export type InventoryPdfData = {
  title: string;
  documentTitle: string;
  subtitle: string;
  identity: [{ label: string; value: string }, { label: string; value: string }];
  address?: string | null;
  notes?: string[];
  warnings?: string[];
  sections: InventoryPdfSection[];
  footer: string;
};
export type InventoryPdfOptions = { branding?: DocumentBranding; generatedAt?: Date };

/** One paginated inventory document renderer, shared by worksites and providers. */
export async function createInventoryReportPdf(data: InventoryPdfData, options: InventoryPdfOptions = {}): Promise<Blob> {
  const brand = options.branding ?? documentBranding;
  const response = await fetch(brand.logoUrl);
  if (!response.ok) throw new Error('No se pudo cargar el logo de la empresa. Intenta nuevamente.');
  const logo = new Uint8Array(await response.arrayBuffer());
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  pdf.setProperties({ title: data.documentTitle, author: brand.companyName, creator: DEFAULT_SERVICE_NAME });
  const dark: [number, number, number] = [28, 40, 49];
  const muted: [number, number, number] = [91, 105, 114];
  const left = 12, right = 198, width = right - left, bottom = 280;
  const stamp = new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', dateStyle: 'medium', timeStyle: 'short' }).format(options.generatedAt ?? new Date());
  let y = 0, tableTop = 0;
  let section: InventoryPdfSection | null = null;
  const header = () => {
    pdf.setTextColor(...dark); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(9);
    const image = pdf.getImageProperties(logo);
    const scale = Math.min(27 / image.width, 25 / image.height);
    pdf.addImage(logo, 'PNG', left, 8, image.width * scale, image.height * scale);
    const company = pdf.splitTextToSize(brand.companyName, 111) as string[];
    pdf.text(company, 45, 13);
    const headingY = 13 + company.length * 4;
    pdf.setFontSize(13);
    const title = pdf.splitTextToSize(data.title, 111) as string[];
    pdf.text(title, 45, headingY + 3);
    const subtitleY = headingY + title.length * 5 + 4;
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8); pdf.setTextColor(...muted);
    pdf.text(`${data.subtitle} | ${stamp}`, 45, subtitleY);
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(16); pdf.setTextColor(...dark);
    const byX = right - pdf.getTextWidth(DEFAULT_SERVICE_NAME) - 2;
    pdf.text(DEFAULT_SERVICE_NAME, right, 15, { align: 'right' });
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(9); pdf.text('by', byX, 15, { align: 'right' });
    pdf.setFontSize(6); pdf.text('Finanzas · Inventario · Gestión', right, 20, { align: 'right' });
    const boxY = Math.max(35, subtitleY + 4);
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(9);
    const facts = data.identity.map((fact, index) => pdf.splitTextToSize(fact.value, index ? 75 : 99) as string[]);
    const height = 8 + Math.max(...facts.map(lines => lines.length)) * 3.8;
    if (boxY + height > bottom - 40) throw new Error('Los datos del encabezado son demasiado extensos para el PDF.');
    pdf.setFillColor(...dark); pdf.roundedRect(left, boxY, width, height, 2, 2, 'F');
    data.identity.forEach((fact, index) => {
      const x = index ? 120 : left + 3;
      pdf.setTextColor(192, 205, 215); pdf.setFontSize(6.5); pdf.text(fact.label, x, boxY + 4);
      pdf.setTextColor(255, 255, 255); pdf.setFontSize(9); pdf.text(facts[index], x, boxY + 8.5);
    });
    y = boxY + height + 5;
    if (data.address?.trim()) {
      pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8); pdf.setTextColor(...muted);
      const address = pdf.splitTextToSize(`Dirección: ${data.address.trim()}`, width) as string[];
      if (y + address.length * 3.5 > bottom - 25) throw new Error('Los datos del encabezado son demasiado extensos para el PDF.');
      pdf.text(address, left, y); y += address.length * 3.5 + 3;
    }
  };
  const sectionHeader = () => {
    if (!section) return;
    if (section.title) {
      pdf.setFont('helvetica', 'bold'); pdf.setFontSize(10); pdf.setTextColor(...dark);
      const lines = pdf.splitTextToSize(section.title, width) as string[];
      pdf.text(lines, left, y + 4); y += lines.length * 4.2 + 3;
    }
    if (section.description) {
      pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8); pdf.setTextColor(...muted);
      const lines = pdf.splitTextToSize(section.description, width) as string[];
      pdf.text(lines, left, y + 3); y += lines.length * 3.6 + 3;
    }
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(8);
    const cells = section.columns.map(column => pdf.splitTextToSize(column.label, column.width - 4) as string[]);
    const height = Math.max(...cells.map(cell => cell.length)) * 3.6 + 4;
    if (y + height > bottom - 8) throw new Error('El título de la ubicación es demasiado extenso para el PDF.');
    pdf.setFillColor(233, 238, 241); pdf.rect(left, y, width, height, 'F'); pdf.setTextColor(...dark);
    let x = left;
    section.columns.forEach((column, index) => {
      pdf.text(cells[index], column.numeric ? x + column.width - 2 : x + 2, y + 4.7, { align: column.numeric ? 'right' : 'left' });
      x += column.width;
    });
    y += height; tableTop = y;
  };
  const nextPage = () => { pdf.addPage(); header(); sectionHeader(); };
  const paragraph = (value: string, warning = false) => {
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8);
    const lines = pdf.splitTextToSize(value, width) as string[];
    for (const line of lines) {
      if (y + 5 > bottom) nextPage();
      pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8);
      pdf.setTextColor(...(warning ? [154, 52, 18] as [number, number, number] : muted));
      pdf.text(line, left, y + 3); y += 3.8;
    }
    y += 3;
  };
  header();
  for (const note of data.notes ?? []) paragraph(note);
  for (const warning of data.warnings ?? []) paragraph(warning, true);
  for (const current of data.sections) {
    if (!current.columns.length || Math.abs(current.columns.reduce((sum, column) => sum + column.width, 0) - width) > 0.1) {
      throw new Error('Las columnas del PDF no tienen un ancho válido.');
    }
    section = null;
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(10);
    const titleHeight = current.title ? (pdf.splitTextToSize(current.title, width) as string[]).length * 4.2 + 3 : 0;
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8);
    const descriptionHeight = current.description ? (pdf.splitTextToSize(current.description, width) as string[]).length * 3.6 + 3 : 0;
    if (y + titleHeight + descriptionHeight + 25 > bottom) nextPage();
    section = current; sectionHeader();
    if (!current.rows.length) paragraph(current.emptyText);
    current.rows.forEach((row, index) => {
      pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8);
      const cells = current.columns.map(column => {
        const value = row[column.key] ?? '';
        return pdf.splitTextToSize(typeof value === 'number' ? value.toLocaleString('es-CO', { maximumFractionDigits: 6 }) : value, column.width - 4) as string[];
      });
      const count = Math.max(...cells.map(cell => cell.length));
      const rowHeight = Math.max(8, count * 3.6 + 3);
      if (y + rowHeight > bottom && rowHeight <= bottom - tableTop) nextPage();
      let offset = 0;
      while (offset < count) {
        if (y + 8 > bottom) nextPage();
        const take = Math.min(count - offset, Math.max(1, Math.floor((bottom - y - 3) / 3.6)));
        const height = Math.max(8, take * 3.6 + 3);
        if (index % 2 === 1) { pdf.setFillColor(247, 249, 250); pdf.rect(left, y, width, height, 'F'); }
        pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8); pdf.setTextColor(...dark);
        let x = left;
        current.columns.forEach((column, cellIndex) => {
          const lines = cells[cellIndex].slice(offset, offset + take);
          if (lines.length) pdf.text(lines, column.numeric ? x + column.width - 2 : x + 2, y + 4.8, { align: column.numeric ? 'right' : 'left' });
          x += column.width;
        });
        pdf.setDrawColor(218, 226, 231); pdf.setLineWidth(0.15); pdf.line(left, y + height, right, y + height);
        y += height; offset += take;
        if (offset < count) nextPage();
      }
    });
    y += 7;
  }
  const pages = pdf.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    pdf.setPage(page); pdf.setDrawColor(218, 226, 231); pdf.line(left, 284, right, 284);
    pdf.setTextColor(...muted); pdf.setFont('helvetica', 'normal'); pdf.setFontSize(7);
    pdf.text(`Generado con ${DEFAULT_SERVICE_NAME} | ${data.footer}`, left, 289);
    pdf.text(`Página ${page} de ${pages}`, right, 289, { align: 'right' });
  }
  return pdf.output('blob');
}
