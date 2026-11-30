// Shared bits for admin views.
import { html, raw, crew, fmtPts, fmtTime } from '../core.js';

export const teamOptions = (teams, selected, { placeholder = 'Select crew…' } = {}) =>
  html`<option value="">${placeholder}</option>${teams.map((t) => html`<option value="${t.id}" ${String(t.id) === String(selected) ? 'selected' : ''}>${t.name}</option>`)}`;

export function leaderboardTable(lb, { limit = 999, compact = false, selectable = false, selected = new Set() } = {}) {
  const rows = lb.rows.slice(0, limit);
  const elig = rows.filter((r) => !r.disqualified);
  const cutAfter = elig[lb.qualifyCount - 1]?.teamId;
  return html`<div class="table-wrap"><table class="t">
    <thead><tr>${selectable ? html`<th>Final</th>` : ''}<th>#</th><th>Crew</th>${compact ? '' : html`<th class="num">R1</th><th class="num">R2</th>`}<th class="num">Total</th><th></th></tr></thead>
    <tbody>${rows.map((r) => html`
      <tr class="${r.projectedQualifier ? 'hl' : ''} ${r.disqualified ? 'dq' : ''}">
        ${selectable ? html`<td><input type="checkbox" class="pick" value="${r.teamId}" ${selected.has(r.teamId) ? 'checked' : ''} ${r.disqualified ? 'disabled' : ''} aria-label="Select ${r.name}"></td>` : ''}
        <td class="rank ${r.rank && r.rank <= 3 ? `r${r.rank}` : ''}">${r.rank ?? '—'}</td>
        <td>${crew(r.name, r.color)}</td>
        ${compact ? '' : html`<td class="num">${fmtPts(r.r1)} <span class="dim">(${r.r1Entries})</span></td><td class="num">${fmtPts(r.r2)} <span class="dim">(${r.r2Judges}j)</span></td>`}
        <td class="num"><b>${fmtPts(r.total)}</b></td>
        <td>${r.disqualified ? html`<span class="badge bad">DQ</span>` : r.qualified ? html`<span class="badge gold">Finalist</span>` : r.projectedQualifier ? html`<span class="badge ok">Top ${lb.qualifyCount}</span>` : ''}</td>
      </tr>${r.teamId === cutAfter && rows.length > lb.qualifyCount ? html`<tr class="cutline"><td colspan="9"><div><span>QUALIFICATION LINE</span></div></td></tr>` : ''}`)}
    </tbody></table></div>`;
}

export function activityFeed(items) {
  if (!items.length) return html`<div class="empty">No activity yet.</div>`;
  return html`<ul class="feed">${items.map((a) => html`<li class="${a.type}"><time>${fmtTime(a.created_at)}</time><span>${a.message}</span></li>`)}</ul>`;
}

export const yes = raw('✓');
