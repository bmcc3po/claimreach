import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer, supabaseAdmin } from '@/lib/supabase-server';
import { gateUser } from '@/lib/gate';
import { loadPartnerReport, loadReportAccess } from '@/lib/partner-report-server';
import { REPORT_RESPONSE_HEADERS } from '@/lib/partner-report-access';
export const runtime = 'edge';
export const dynamic = 'force-dynamic';
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: REPORT_RESPONSE_HEADERS });

/** Owner preview uses the exact external report projection, never staff rows,
 * an impersonated identity, or caller-supplied firm/campaign/source scope. */
export async function GET() {
  try {
    const user = await gateUser(await supabaseServer());
    if (!user) return reply({ error:'Sign in with your owner account to preview this report.' },401);
    if (user.role !== 'owner') return reply({ error:'Only the owner can preview this report.' },403);
    const db = supabaseAdmin(), access = await loadReportAccess(db);
    if (!access) return reply({ error:'The PR Digital report is not active.' },503);
    return reply(await loadPartnerReport(db,access,true));
  } catch { return reply({ error:'The PR Digital preview is temporarily unavailable. Please try again.' },503); }
}


/** BMC-only publication. Never writes to the firm's case decision or stage. */
export async function PATCH(req: NextRequest) {
  const origin = req.headers.get('origin');
  if (origin !== new URL(req.url).origin || req.headers.get('sec-fetch-site') === 'cross-site')
    return reply({ error:'Open this from your signed-in ClaimReach reports.' },403);
  try {
    const user = await gateUser(await supabaseServer());
    if (!user) return reply({ error:'Sign in with your owner account.' },401);
    if (user.role !== 'owner') return reply({ error:'Owner approval is required.' },403);
    const raw = await req.text();
    if (raw.length > 1500) return reply({ error:'Invalid update.' },400);
    const body = JSON.parse(raw);
    const claimId = typeof body?.claimId === 'string' ? body.claimId : '';
    const status = body?.status;
    const note = typeof body?.note === 'string' ? body.note.trim() : '';
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(claimId) ||
        !['signed','signed_paid','dropped'].includes(status) ||
        note.length > 500 || (status === 'dropped' && !note))
      return reply({ error:'Choose a valid status and provide a drop reason.' },400);
    const db = supabaseAdmin();
    const access = await loadReportAccess(db);
    if (!access) return reply({ error:'The partner report is not active.' },503);
    // The very same scoped projection is the publication allowlist.
    const report = await loadPartnerReport(db, access, true);
    if (!report.rows.some(r => r.claimId === claimId && r.signed === 'Yes'))
      return reply({ error:'Signed case not available in your approved partner scope.' },404);
    const current = await db.from('claims').select('id,answers,updated_at')
      .eq('id',claimId).eq('firm_id',access.firm_id).eq('campaign_id',access.campaign_id)
      .eq('claim_type','mva').maybeSingle();
    if (current.error || !current.data?.updated_at) return reply({ error:'Could not verify current case version.' },409);
    const old = current.data.answers && typeof current.data.answers === 'object' &&
      !Array.isArray(current.data.answers) ? current.data.answers : {};
    const previous = old.pr_digital_publication;
    const history = Array.isArray(old.pr_digital_publication_history) ? old.pr_digital_publication_history.slice(-49) : [];
    const publication = {
      source:'owner_partner_report', reviewer_role:'owner', status, note,
      published_at:new Date().toISOString(), published_by:user.id
    };
    const updated = await db.from('claims').update({ answers: {
      ...old, pr_digital_publication:publication,
      pr_digital_publication_history: previous ? [...history,previous] : history,
    } }).eq('id',claimId).eq('firm_id',access.firm_id)
      .eq('campaign_id',access.campaign_id).eq('updated_at',current.data.updated_at)
      .select('id').maybeSingle();
    if (updated.error || !updated.data) return reply({ error:'Case changed during this update. Refresh and retry.' },409);
    return reply({ ok:true, status });
  } catch {
    return reply({ error:'Could not publish this status. Please try again.' },503);
  }
}
