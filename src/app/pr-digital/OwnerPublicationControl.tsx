'use client';
import { useState } from 'react';
import type { PartnerReportRow } from '@/lib/partner-report';

/** Rendered only by the owner preview. Never included in the partner dashboard. */
export default function OwnerPublicationControl({ row, onSaved }: {
  row:PartnerReportRow; onSaved:()=>void
}) {
  const current = row.publicCaseStatus === 'Signed & Paid' ? 'signed_paid' :
    row.publicCaseStatus === 'Dropped' ? 'dropped' : 'signed';
  const [status,setStatus] = useState(current);
  const [note,setNote] = useState(row.publicCaseNote || '');
  const [saving,setSaving] = useState(false);
  const [error,setError] = useState('');
  if (!row.claimId || row.signed !== 'Yes') return null;
  async function publish() {
    setSaving(true);setError('');
    try {
      const response = await fetch('/api/owner/pr-digital-report',{
        method:'PATCH', credentials:'same-origin',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({claimId:row.claimId,status,note})
      });
      if (!response.ok) {
        const body = await response.json().catch(()=>({}));
        throw new Error(body.error || 'Update not saved');
      }
      onSaved();
    } catch(e) {
      setError(e instanceof Error?e.message:'Update not saved');
    } finally {setSaving(false);}
  }
  return <div style={{display:'flex',flexDirection:'column',gap:6,minWidth:200}}>
    <select aria-label={`Partner status for ${row.name}`} value={status} onChange={e=>setStatus(e.target.value)}
      style={{maxWidth:210}}>
      <option value="signed">Signed (pending BMC update)</option>
      <option value="signed_paid">Signed &amp; Paid (payment sent)</option>
      <option value="dropped">Dropped (BMC confirmed)</option>
    </select>
    <input aria-label={`BMC note for ${row.name}`} value={note}
      onChange={e=>setNote(e.target.value)} maxLength={500} placeholder="BMC-approved note / drop reason" />
    <button type="button" className="pr-secondary" disabled={saving || (status==='dropped'&&!note.trim())}
      onClick={()=>void publish()}>{saving?'Saving…':'Publish BMC update'}</button>
    {error&&<small role="alert">{error}</small>}
  </div>;
}
