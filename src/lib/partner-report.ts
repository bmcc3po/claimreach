import { businessResponseMinutes, responseTimestamp } from './partner-response-time';
import { partnerCallHistory, type PartnerCall } from './partner-call-history';
import { isActiveFile, isTestFile } from './file-visibility';
import { sourceRefMatchesLead, type PartnerSourceRef } from './partner-access';
import { summarizePartnerRows } from './partner-report-view';
import { resolveFileStatus, DEFAULT_DQ_REASONS } from './statuses';
import { publicFirmOutcomeAudit, type PartnerFirmAudit } from './partner-firm-outcome-audit';
import type { SignatureReportRow } from './signature-report';
import type { ReportAccess } from './partner-report-access';
import { paxParentId } from './linked-files';

export type PartnerReportRow = {
  // Firm phase and cancellation evidence, independently sourced from the source-system status.
  firmAudit?: PartnerFirmAudit;
  /** Partner-facing signed case status, manually published by BMC. */
  publicCaseStatus?: 'Signed' | 'Signed & Paid' | 'Dropped' | null;
  publicCaseNote?: string | null;
  /** Only present in the owner-preview API; never included in partner JSON. */
  claimId?: string;
  recordType?: 'original_lead' | 'additional_claimant';
  signatureProof?: string;
  dqReason?: string | null;
  name: string; phone: string; receivedAt: string | null; called: boolean; firmDeclined: boolean;
  signed: 'Yes' | 'No' | 'Check signature'; signedAt: string | null; status: string;
  statusKey: string; deliveryGroup: 'awaiting' | 'sent' | 'declined' | null;
  claimReachReceivedAt: string | null; firstResponseOutboundAt: string | null;
  speedMinutes: number | null; callDurationSeconds: number | null; state: string | null;
  lastActivityAt: string | null; notes: string | null;
  callHistory: PartnerCall[]; attemptCount: number; inboundCount: number; manualLogCount: number;
  firstOutboundAt: string | null; lastOutboundAt: string | null; responseTimeReason: string | null;
};
export type PartnerReportSummary = {
  total: number; signed: number; unsigned: number; verify: number; called: number;
  awaitingDelivery: number; sentToFirm: number; declined: number;
  inProgress: number; lost: number; firmDeclined: number; signRate: number; averageSpeedMinutes: number | null; speedSamples: number;
  signedClaims?: number; additionalClaimants?: number;
};
const date = (v: unknown): string | null => typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null;
/** Recover the original date from the exact source snapshot, never its sync timestamp. */
export function partnerReceivedDate(lead: any): string | null {
  if (date(lead.lawruler_created_at)) return lead.lawruler_created_at;
  const receipt = lead.vendor_fields?.partner_receipt_audit;
  if (receipt?.source === 'approved_partner_roster' && receipt?.partner_key === 'pr-digital' &&
    receipt?.source_lead_id === lead.lawruler_ref_no && receipt?.firm_id === lead.firm_id &&
    typeof receipt?.received_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(receipt.received_date) &&
    date(receipt.received_date) && new Date(receipt.received_date).toISOString().slice(0,10) === receipt.received_date) return receipt.received_date;
  if (lead.source_system !== 'lawruler') return date(lead.created_at);
  const source = lead.vendor_fields?.sources?.lawruler;
  if (source?.LeadID !== lead.lawruler_ref_no || String(source?.CaseType || '').trim().toLowerCase() !== 'inno mva') return null;
  const value = String(source?.LeadCreated || '').trim();
  const us = value.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  const iso = us ? `${us[3]}-${us[1].padStart(2,'0')}-${us[2].padStart(2,'0')}` : value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || !date(iso) || new Date(iso).toISOString().slice(0,10) !== iso) return null;
  return iso;
}
export function partnerAllowedLeads(access: Pick<ReportAccess, 'firm_id' | 'scope'>, leads:any[], refs:PartnerSourceRef[]) {
  const originals = leads.filter(l => l.firm_id === access.firm_id && isActiveFile(l) && !isTestFile(l) &&
    (access.scope === 'campaign' || refs.some(r => r.partner_key === 'pr-digital' && sourceRefMatchesLead(r,l))));
  const ids = new Set(originals.map(l=>l.id));
  return leads.filter(l => ids.has(l.id) || l.firm_id === access.firm_id && isActiveFile(l) && !isTestFile(l) &&
    !!paxParentId(l.external_id) && ids.has(paxParentId(l.external_id)));
}
/** The only public projection. Never spread a lead, signature row, or document. */
export function partnerReportData(access: Pick<ReportAccess, 'firm_id' | 'campaign_id' | 'scope'>,
  leads: any[], claims: any[], signatures: SignatureReportRow[], refs: PartnerSourceRef[],
  evidence: { calls?: any[]; notes?: any[]; activities?: any[]; callLogs?: any[]; dqReasons?: { key: string; label: string }[] } = {}, ownerPreview = false) {
  const allowed = partnerAllowedLeads(access,leads,refs);
  const rows: PartnerReportRow[] = allowed.flatMap(lead => {
    const original = access.scope === 'campaign' || refs.some(r=>r.partner_key === 'pr-digital' && sourceRefMatchesLead(r,lead));
    const matters = claims.filter(c => c.lead_id === lead.id && c.firm_id === access.firm_id &&
      c.campaign_id === access.campaign_id && c.claim_type === 'mva');
    if (matters.length !== 1) return []; // Never choose an ambiguous matter.
    const sig = signatures.find(s => s.claimId === matters[0].id);
    if (!sig || sig.archived || sig.test) return [];
    if (!original && sig.state !== 'signed') return [];
    // Do NOT project an internal firm decision to the marketing partner.
    // BMC alone publishes post-sign outcomes through the owner-only endpoint.
    const internalDeclined = sig.declined || sig.decisionKey === 'turned_down';
    const status = sig.status;
    const sole = claims.filter(c => c.lead_id === lead.id && c.firm_id === access.firm_id).length === 1;
    const claim = matters[0];
    const scoped = (r: any) => r.firm_id === access.firm_id && r.lead_id === lead.id &&
      (r.claim_id === claim.id || !r.claim_id && sole);
    // Communications have no claim_id. Do not attribute another matter's calls.
    const comms = sole ? (evidence.calls || []).filter(scoped) : [];
    const calls = comms.filter(r => ['call','voicemail'].includes(r.channel));
    const logs = (evidence.callLogs || []).filter(scoped);
    const contact = partnerCallHistory(calls, logs);
    const callDates = calls.filter(r => r.direction === 'outbound').map(r => date(r.occurred_at)).filter((v): v is string => !!v);
    const first = [sole ? date(lead.first_dialed_at) : null, ...callDates]
      .filter((v): v is string => !!v).sort((a,b) => Date.parse(a)-Date.parse(b))[0] || null;
    const called = !!(first || calls.some(r => date(r.occurred_at)) || logs.some(r => date(r.created_at)) || sole && date(lead.last_called_at));
    const parent = !original ? allowed.find(l=>l.id===paxParentId(lead.external_id) && l.firm_id===lead.firm_id) : null;
    const receivedAt = partnerReceivedDate(parent || lead);
    // The owner-defined clock starts when ClaimReach created/imported this lead.
    // Source receipt remains separate for historical grouping and date filters.
    const claimReachReceivedAt = responseTimestamp(lead.created_at);
    const outboundDates = calls.filter(c => c.direction === 'outbound' && c.provider && c.logged_manually !== true)
      .map(c => responseTimestamp(c.occurred_at)).filter((v): v is string => !!v).sort((a,b) => Date.parse(a)-Date.parse(b));
    const firstResponseOutboundAt = claimReachReceivedAt ? outboundDates.find(at => Date.parse(at) >= Date.parse(claimReachReceivedAt)) || null : null;
    const speedMinutes = businessResponseMinutes(claimReachReceivedAt, firstResponseOutboundAt);
    const responseTimeReason = !claimReachReceivedAt ? 'ClaimReach receipt time missing' : !outboundDates.length ? 'Recorded outbound call time missing' : !firstResponseOutboundAt ? 'No recorded outbound after ClaimReach receipt' : null;
    const notes = [...(evidence.notes || []).filter(r => scoped(r) && ['file','call'].includes(r.scope)).map(r => ({ at:r.created_at, body:r.body })),
      ...logs.map(r => ({ at:r.created_at, body:r.notes }))]
      .filter(r => date(r.at) && typeof r.body === 'string' && r.body.trim())
      .sort((a,b) => Date.parse(b.at)-Date.parse(a.at));
    const activities = (evidence.activities || []).filter(r => r.firm_id === access.firm_id && r.lead_id === lead.id &&
      (r.meta?.claim_id === claim.id || !r.meta?.claim_id && sole));
    const lastActivityAt = [...comms.map(r => date(r.occurred_at)), sole ? date(lead.last_called_at) : null, ...logs.map(r => date(r.created_at)), ...notes.map(r => date(r.at)),
      ...activities.map(r => date(r.created_at)), date(sig.signedAt), date(sig.deliveredAt), date(sig.decisionAt)]
      .filter((v): v is string => !!v).sort((a,b) => Date.parse(b)-Date.parse(a))[0] || null;
    const durations = calls.filter(r => r.channel === 'call' && typeof r.duration_sec === 'number' && r.duration_sec >= 0);
    const key = sig.statusKey || claim.status || 'new';
    // A recorded call is progress even when a legacy import kept the New key.
    // This is a read-only presentation; signed/closed statuses take precedence.
    const statusKey = sig.state === 'signed' ? 'signed' :
      !internalDeclined && sig.state === 'unsigned' && key === 'new' && called ? 'contacting' : key;
    // Only explicit owner publication may change a signed case from "Signed".
    // Intake answers, firm archives, firm decisions and agent notes are not publication.
    const candidate = claim.answers?.pr_digital_publication;
    const published = candidate?.source === 'owner_partner_report' && candidate?.reviewer_role === 'owner' &&
      typeof candidate.published_at === 'string' && Number.isFinite(Date.parse(candidate.published_at));
    const publicCaseStatus = sig.state !== 'signed' ? null :
      published && candidate.status === 'signed_paid' ? 'Signed & Paid' as const :
      published && candidate.status === 'dropped' ? 'Dropped' as const : 'Signed' as const;
    const publicCaseNote = published && typeof candidate.note === 'string' && candidate.note.length <= 500
      ? candidate.note : null;
    const firmDeclined = publicCaseStatus === 'Dropped';
    const displayStatus = sig.state === 'signed' ? publicCaseStatus! :
      statusKey !== key ? resolveFileStatus({ status: statusKey }).label : status;
    // Retain only an arithmetic 30-day clock; never serialize private firm audits.
    const firmAudit = publicFirmOutcomeAudit({}, sig.state === 'signed' ? sig.signedAt : null);
    const auditedStatus = displayStatus;
    const safeNotes = notes.filter(n=>!/(?:claimpoint|\binvoice|\bbilling|\bmargin|\bAR\b|\b7[ -]*day|seven[ -]*day|2[,.]?000)/i.test(n.body));
    const rawState = String(lead.mail_state || '').trim();
    const state = /^[a-z]{2}$/i.test(rawState) ? rawState.toUpperCase() : rawState || null;
    const deliveryGroup = sig.state !== 'signed' ? null : publicCaseStatus === 'Dropped' ? 'declined' as const :
      publicCaseStatus === 'Signed & Paid' ? 'sent' as const : 'awaiting' as const;
    const dqReason = sig.state !== 'signed' && (sig.disqualified || ['not_interested','dead'].includes(statusKey)) ?
      (evidence.dqReasons ?? DEFAULT_DQ_REASONS).find(r=>r.key===claim.dq_reason_key)?.label || (claim.dq_reason_key==='declined'?'Declined, not interested':'Reason not documented') : null;
    return [{ recordType:original?'original_lead' as const:'additional_claimant' as const, signatureProof:sig.detail || 'Signature evidence report', dqReason,
      name: lead.claimant_name || [lead.first_name, lead.last_name].filter(Boolean).join(' ') || 'Name not recorded',
      phone: lead.phone || '', receivedAt, firmAudit, publicCaseStatus, publicCaseNote,
      ...(ownerPreview ? { claimId: claim.id } : {}),
      statusKey, deliveryGroup, state, lastActivityAt,
      notes: sig.state === 'signed' ? publicCaseNote : safeNotes[0]?.body.trim() || null,
      speedMinutes, responseTimeReason, claimReachReceivedAt, firstResponseOutboundAt,
      callHistory: contact.history, attemptCount: contact.attemptCount, inboundCount: contact.inboundCount, manualLogCount: contact.manualLogCount,
      firstOutboundAt: first, lastOutboundAt: contact.lastOutboundAt,
      callDurationSeconds: durations.length ? durations.reduce((sum,r) => sum + r.duration_sec, 0) : null,
      called, firmDeclined,
      signed: sig.state === 'signed' ? 'Yes' as const : sig.state === 'verify' ? 'Check signature' as const : 'No' as const,
      signedAt: sig.state === 'signed' ? sig.signedAt : null,
      status: sig.state === 'verify' ? `${auditedStatus} · signature needs verification` : auditedStatus }];
  }).sort((a,b) => (b.receivedAt || '').localeCompare(a.receivedAt || '') || a.name.localeCompare(b.name));
  return { rows, summary: summarizePartnerRows(rows) };
}
/** Keep the public projection shared with the summary's eligibility rules. */
export function partnerReportRows(...args: Parameters<typeof partnerReportData>): PartnerReportRow[] {
  return partnerReportData(...args).rows;
}
