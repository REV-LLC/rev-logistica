'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { getCurrentUserRole, getCurrentUserSession } from '@/lib/auth';
import { downloadRemissionCorrectionPdf } from './remission-correction-pdf';
import { correctionRecoveryKey, correctionRequest, correctionSelection, readCorrectionRecovery, saveCorrectionRecovery,
  type CorrectionContext, type CorrectionEnvelope, type CorrectionResult, type CorrectionSelection } from './remission-correction';

export function useRemissionCorrection({ documentId, opened, onApplied }: { documentId: string; opened: boolean; onApplied: () => void | Promise<void> }) {
  const role = getCurrentUserRole();
  const allowed = role === 'ADMIN' || role === 'OFFICE';
  const session = getCurrentUserSession();
  const recoveryKey = correctionRecoveryKey(documentId, session?.sub ?? session?.email ?? 'local');
  const path = `/documents/${encodeURIComponent(documentId)}/corrections`;
  const [context, setContext] = useState<CorrectionContext | null>(null);
  const [reason, setReason] = useState('');
  const [siteId, setSiteId] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [selected, setSelected] = useState<CorrectionSelection>({});
  const [envelope, setEnvelope] = useState<CorrectionEnvelope | null>(null);
  const [result, setResult] = useState<CorrectionResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'context' | 'preview' | 'confirm' | 'recover' | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [invoicesAcknowledged, setInvoicesAcknowledged] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [pendingCorrectionId, setPendingCorrectionId] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const active = useRef(false);
  const pendingPreview = useRef<{ signature: string; requestId: string } | null>(null);
  const mounted = useRef(true);
  const generation = useRef(0);
  const appliedCallback = useRef(onApplied);
  const notified = useRef(new Set<string>());
  useEffect(() => { appliedCallback.current = onApplied; }, [onApplied]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const applied = useCallback(async (value: CorrectionResult) => {
    if (!mounted.current) return;
    setResult(value); setUncertain(false); setPendingCorrectionId(null); setError(null); saveCorrectionRecovery(recoveryKey, null);
    if (!notified.current.has(value.id)) {
      notified.current.add(value.id);
      try { await appliedCallback.current(); }
      catch { if (mounted.current) setError('La corrección quedó aplicada. Actualiza el documento para ver sus datos más recientes.'); }
      try { const current = await api<CorrectionContext>(`${path}/context`); if (mounted.current) setContext(current); } catch { /* The applied result remains authoritative; history reloads on the next open. */ }
    }
  }, [recoveryKey, path]);

  const restore = useCallback(async (value: CorrectionEnvelope, current: CorrectionContext) => {
    setEnvelope(value); setPendingCorrectionId(value.id); setResult(null); setAcknowledged(false); setInvoicesAcknowledged(false);
    setUncertain(Boolean(value.confirmedAt) && value.status !== 'APPLIED');
    if (value.request) {
      setReason(value.request.reason); setSelected(correctionSelection(value));
      const target = value.request.customerWorksiteId ?? current.document.customerWorksiteId ?? '';
      setSiteId(target); setCustomerId(current.sites.find(site => site.id === target)?.customer.id ?? current.document.customerWorksite?.customer.id ?? '');
    }
    if (value.status === 'APPLIED' && value.result) await applied(value.result);
    else saveCorrectionRecovery(recoveryKey, value.id);
  }, [applied, recoveryKey]);

  useEffect(() => {
    if (!opened || !allowed) return;
    const controller = new AbortController(); const version = ++generation.current;
    setBusy('context'); setError(null); setPendingCorrectionId(null); setContext(null); setResult(null); setEnvelope(null); setSelected({}); setReason(''); setUncertain(false);
    void (async () => {
      try {
        const current = await api<CorrectionContext>(`${path}/context`, { signal: controller.signal });
        if (controller.signal.aborted || version !== generation.current) return;
        setContext(current); setSiteId(current.document.customerWorksiteId ?? '');
        setCustomerId(current.document.customerWorksite?.customer.id ?? '');
        const pending = readCorrectionRecovery(recoveryKey);
        if (pending) {
          setPendingCorrectionId(pending);
          try {
            const saved = await api<CorrectionEnvelope>(`${path}/${encodeURIComponent(pending)}`, { signal: controller.signal });
            if (!controller.signal.aborted && version === generation.current) await restore(saved, current);
          } catch (cause) {
            if (controller.signal.aborted) return;
            if (cause instanceof ApiError && [403, 404, 409].includes(cause.status)) { saveCorrectionRecovery(recoveryKey, null); setPendingCorrectionId(null); }
            else setUncertain(true);
            setError('No se pudo recuperar la última propuesta. Puedes consultarla en el historial antes de generar otra.');
          }
        }
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'No se pudo cargar la remisión.');
      } finally { if (!controller.signal.aborted && version === generation.current) setBusy(null); }
    })();
    return () => { controller.abort(); };
  }, [opened, allowed, path, recoveryKey, restore]);

  useEffect(() => {
    if (!envelope) { setExpired(false); return; }
    const remaining = Date.parse(envelope.expiresAt) - Date.now();
    setExpired(!Number.isFinite(remaining) || remaining <= 0);
    if (!Number.isFinite(remaining) || remaining <= 0) return;
    const timer = window.setTimeout(() => setExpired(true), Math.min(remaining, 2147483647));
    return () => window.clearTimeout(timer);
  }, [envelope]);

  const invalidate = useCallback(() => {
    if (uncertain || busy === 'confirm') return false;
    pendingPreview.current = null;
    setEnvelope(null); setPendingCorrectionId(null); setResult(null); setError(null); setAcknowledged(false); setInvoicesAcknowledged(false);
    saveCorrectionRecovery(recoveryKey, null); return true;
  }, [uncertain, busy, recoveryKey]);

  async function preview() {
    if (!context || active.current || uncertain) return;
    let request;
    try {
      const candidate = correctionRequest(context.document, reason, siteId, selected, '');
      const signature = JSON.stringify(candidate);
      if (!pendingPreview.current || pendingPreview.current.signature !== signature) pendingPreview.current = { signature, requestId: crypto.randomUUID() };
      request = { ...candidate, requestId: pendingPreview.current.requestId };
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Revisa los datos de la propuesta.'); return; }
    active.current = true; setBusy('preview'); setError(null); setAcknowledged(false); setInvoicesAcknowledged(false);
    try {
      const value = await api<CorrectionEnvelope>(`${path}/preview`, { method: 'POST', json: request });
      pendingPreview.current = null;
      if (mounted.current) { setEnvelope({ ...value, request: value.request ?? request }); setPendingCorrectionId(value.id); saveCorrectionRecovery(recoveryKey, value.id); }
    } catch (cause) {
      if (cause instanceof ApiError && [400, 409].includes(cause.status)) pendingPreview.current = null;
      if (mounted.current) setError(cause instanceof Error ? cause.message : 'No se pudo calcular la vista previa.');
    }
    finally { active.current = false; if (mounted.current) setBusy(null); }
  }

  async function recover(id: string) {
    if (!context || active.current) return;
    active.current = true; setBusy('recover'); setError(null);
    try {
      const value = await api<CorrectionEnvelope>(`${path}/${encodeURIComponent(id)}`);
      if (mounted.current) await restore(value, context);
    } catch (cause) {
      if (!mounted.current) return;
      if (cause instanceof ApiError && cause.status === 409) {
        setEnvelope(null); setPendingCorrectionId(null); setUncertain(false); setAcknowledged(false); setInvoicesAcknowledged(false); saveCorrectionRecovery(recoveryKey, null);
        setError(`${cause.message} Genera una nueva vista previa antes de confirmar.`);
      } else setError(cause instanceof Error ? cause.message : 'No se pudo consultar la corrección.');
    }
    finally { active.current = false; if (mounted.current) setBusy(null); }
  }

  const hasInvoices = Boolean(envelope?.preview.annexes.some(annex => annex.invoiceNumber));
  const canConfirm = Boolean(envelope && envelope.status === 'PREVIEW' && !envelope.preview.blockers.length && acknowledged
    && (!hasInvoices || invoicesAcknowledged) && envelope.preview.preserved.files && envelope.preview.preserved.quantities && envelope.preview.pdf.archivePrevious
    && (!expired || uncertain) && !result);
  async function confirm() {
    if (!envelope || !canConfirm || active.current) return;
    active.current = true; setBusy('confirm'); setError(null); saveCorrectionRecovery(recoveryKey, envelope.id);
    try {
      const value = await api<CorrectionResult>(`${path}/${encodeURIComponent(envelope.id)}/confirm`, {
        method: 'POST', json: { fingerprint: envelope.fingerprint, acknowledgeInvoicedAnnexes: hasInvoices && invoicesAcknowledged },
      });
      await applied(value);
    } catch (cause) {
      if (!mounted.current) return;
      if (cause instanceof ApiError && cause.status === 409) {
        setEnvelope(null); setPendingCorrectionId(null); setUncertain(false); setAcknowledged(false); setInvoicesAcknowledged(false); saveCorrectionRecovery(recoveryKey, null);
        try { const current = await api<CorrectionContext>(`${path}/context`); if (mounted.current) setContext(current); } catch { /* The next preview still validates current server state. */ }
        setError(`${cause.message} Genera una nueva vista previa antes de confirmar.`);
      } else {
        setUncertain(true);
        setError(`${cause instanceof Error ? cause.message : 'No se pudo confirmar el resultado.'} Comprueba el resultado o reintenta esta misma solicitud; no se duplicará la corrección.`);
      }
    } finally { active.current = false; if (mounted.current) setBusy(null); }
  }

  async function downloadPdf(fileId: string, previous = false) {
    if (downloading) return;
    setDownloading(fileId); setFileError(null);
    try {
      await downloadRemissionCorrectionPdf(fileId, context?.document.consecutive, previous);
    } catch (cause) { setFileError(cause instanceof Error ? cause.message : 'No se pudo descargar el PDF.'); }
    finally { if (mounted.current) setDownloading(null); }
  }
  return { role, allowed, context, reason, siteId, customerId, selected, envelope, result, error, fileError, busy, downloading,
    acknowledged, invoicesAcknowledged, uncertain, pendingCorrectionId, expired, hasInvoices, canConfirm,
    setReason, setSiteId, setCustomerId, setSelected, setAcknowledged, setInvoicesAcknowledged, invalidate, preview, confirm, recover, downloadPdf };
}
