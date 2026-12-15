"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { getCurrentUserSession } from "@/lib/auth";
import {
  transferInstant,
  transferRecoveryKey,
  type TransferContext,
  type TransferHistory,
  type TransferEnvelope,
  type TransferResult,
} from "./worksite-transfer";
export function useWorksiteTransfer({
  siteId,
  opened,
  context,
  receiving,
  onApplied,
}: {
  siteId: string;
  opened: boolean;
  context: TransferContext;
  receiving: TransferHistory | null;
  onApplied: () => void | Promise<void>;
}) {
  const actor = getCurrentUserSession();
  const recoveryKey = transferRecoveryKey(siteId, actor?.sub ?? "local");
  const [openingReviews, setOpeningReviews] = useState<
    Record<
      string,
      {
        originalDeliveredOn: string;
        billingStartsOn: string;
        acknowledgeImportedDate: boolean;
      }
    >
  >({});
  const [mode, setMode] = useState("PHYSICAL"),
    [destination, setDestination] = useState(""),
    [selected, setSelected] = useState<Record<string, string>>({}),
    [reason, setReason] = useState(""),
    [departure, setDeparture] = useState(""),
    [arrival, setArrival] = useState(""),
    [arrived, setArrived] = useState(false);
  const [proposal, setProposal] = useState<TransferEnvelope | null>(null),
    [result, setResult] = useState<TransferResult | null>(null),
    [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [uncertain, setUncertain] = useState(false),
    [ack, setAck] = useState(false),
    [invoiceAck, setInvoiceAck] = useState(false);
  const active = useRef(false),
    generation = useRef(0),
    pending = useRef<{ signature: string; id: string } | null>(null),
    appliedCallback = useRef(onApplied);
  appliedCallback.current = onApplied;
  const save = (id: string | null) => {
    try {
      if (id) localStorage.setItem(recoveryKey, id);
      else localStorage.removeItem(recoveryKey);
    } catch {
      /* Recovery is also available through the backend command ID. */
    }
  };
  const applied = useCallback(
    async (value: TransferResult) => {
      setResult(value);
      setUncertain(false);
      setError(null);
      try {
        localStorage.removeItem(recoveryKey);
      } catch {}
      await appliedCallback.current();
    },
    [recoveryKey],
  );
  const recover = useCallback(
    async (id: string) => {
      const value = await api<TransferEnvelope>(
        `/worksite-transfers/commands/${id}`,
      );
      setProposal(value);
      setUncertain(Boolean(value.confirmedAt) && value.status !== "APPLIED");
      setAck(false);
      setInvoiceAck(false);
      if (value.status === "APPLIED" && value.result)
        await applied(value.result);
    },
    [applied],
  );
  useEffect(() => {
    const version = ++generation.current;
    if (!opened) return;
    setProposal(null);
    setResult(null);
    setError(null);
    setUncertain(false);
    setSelected({});
    setOpeningReviews({});
    setReason("");
    setAck(false);
    setInvoiceAck(false);
    setDestination("");
    setDeparture("");
    setArrival("");
    setArrived(false);
    pending.current = null;
    let id: string | null = null;
    try {
      id = localStorage.getItem(recoveryKey);
    } catch {}
    if (id) {
      active.current = true;
      setBusy(true);
      void recover(id)
        .catch((e) => {
          if (version === generation.current)
            setError(
              e instanceof Error
                ? e.message
                : "No se pudo recuperar la propuesta.",
            );
        })
        .finally(() => {
          active.current = false;
          if (version === generation.current) setBusy(false);
        });
    }
    return () => {
      generation.current++;
    };
  }, [opened, recoveryKey, recover]);
  const invalidate = () => {
    if (uncertain || active.current) return false;
    setProposal(null);
    setAck(false);
    setInvoiceAck(false);
    save(null);
    return true;
  };
  async function preview() {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError(null);
    const version = generation.current;
    try {
      const value = receiving
        ? { reason, arrivedAt: transferInstant(arrival) }
        : {
            mode,
            originSiteId: siteId,
            destinationSiteId: destination,
            reason,
            items: Object.entries(selected).map(
              ([sourceLedgerId, quantity]) => ({
                sourceLedgerId,
                quantity,
                ...(context.lots.find(
                  (l) => l.sourceLedgerId === sourceLedgerId,
                )?.openingReviewRequired
                  ? {
                      openingReview: {
                        ...openingReviews[sourceLedgerId],
                        destinationSiteId: destination,
                        ownerWarehouseId: context.lots.find(
                          (l) => l.sourceLedgerId === sourceLedgerId,
                        )?.ownerWarehouseId,
                      },
                    }
                  : {}),
              }),
            ),
            ...(mode === "PHYSICAL"
              ? {
                  departedAt: transferInstant(departure),
                  ...(arrived ? { arrivedAt: transferInstant(arrival) } : {}),
                }
              : {}),
          };
      const signature = JSON.stringify(value);
      if (pending.current?.signature !== signature)
        pending.current = { signature, id: crypto.randomUUID() };
      const path = receiving
        ? `/worksite-transfers/${receiving.id}/receive-preview`
        : "/worksite-transfers/preview";
      const next = await api<TransferEnvelope>(path, {
        method: "POST",
        json: { ...value, requestId: pending.current.id },
      });
      if (version !== generation.current) return;
      setProposal(next);
      setAck(false);
      setInvoiceAck(false);
      save(next.id);
    } catch (e) {
      if (version === generation.current)
        setError(
          e instanceof Error ? e.message : "No se pudo calcular el traslado.",
        );
    } finally {
      active.current = false;
      if (version === generation.current) setBusy(false);
    }
  }
  async function confirm() {
    if (
      !proposal ||
      active.current ||
      !ack ||
      (proposal.preview.annexes.some((a) => a.invoiceNumber) && !invoiceAck)
    )
      return;
    active.current = true;
    setBusy(true);
    setError(null);
    setUncertain(true);
    save(proposal.id);
    try {
      const value = await api<TransferResult>(
        `/worksite-transfers/commands/${proposal.id}/confirm`,
        {
          method: "POST",
          json: {
            fingerprint: proposal.fingerprint,
            acknowledgeInvoicedAnnexes: invoiceAck,
          },
        },
      );
      await applied(value);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setUncertain(false);
        setProposal(null);
        save(null);
      } else if (e instanceof ApiError && [400, 401, 403].includes(e.status))
        setUncertain(false);
      setError(
        e instanceof Error
          ? e.message
          : "Respuesta pendiente. Reintenta esta misma propuesta.",
      );
      if (!(e instanceof ApiError && e.status === 409)) {
        try {
          await recover(proposal.id);
        } catch {}
      }
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  return {
    mode,
    setMode,
    destination,
    setDestination,
    openingReviews,
    setOpeningReviews,
    selected,
    setSelected,
    reason,
    setReason,
    departure,
    setDeparture,
    arrival,
    setArrival,
    arrived,
    setArrived,
    proposal,
    result,
    error,
    busy,
    uncertain,
    ack,
    setAck,
    invoiceAck,
    setInvoiceAck,
    invalidate,
    preview,
    confirm,
  };
}
