/**
 * DSGN-316 (E15): `specimo import mappings` — the `code` section of specimo.components.json (where each component
 * lives in the app's code, per platform) is sent to the import API, which stores each entry as a proposal for a
 * person to approve in Specimo → Design system → Code. Nothing is approved by the import.
 */

/** The file's `code` section as import mappings: `path` → `codePath`, `import` → `importStatement`. */
export function mappingsFromFile(file) {
  const out = [];
  for (const [componentKey, platforms] of Object.entries(file?.code ?? {})) {
    for (const [platform, m] of Object.entries(platforms)) {
      out.push({ componentKey, platform, codePath: m.path.trim(), ...(m.import ? { importStatement: m.import } : {}), ...(m.props ? { props: m.props } : {}), ...(m.notes ? { notes: m.notes } : {}) });
    }
  }
  return out;
}

/** One line per bucket of an import's identity report; empty when the import named no components. */
export function identityLine(identity) {
  if (!identity) return '';
  const instances = Object.entries(identity.instances ?? {}).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const total = instances.reduce((n, [, c]) => n + c, 0);
  const parts = [];
  if (total) parts.push(`component instances: ${total} (${instances.map(([k, c]) => `${k} ${c}`).join(', ')})`);
  if (identity.unknownComponents?.length) parts.push(`unknown: ${identity.unknownComponents.map((u) => `${u.component} ×${u.count}`).join(', ')}`);
  if (identity.unknownVariants?.length) parts.push(`unknown variants: ${identity.unknownVariants.map((u) => `${u.component}:${u.variant} ×${u.count}`).join(', ')}`);
  if (identity.droppedChildren) parts.push(`${identity.droppedChildren} captured ${identity.droppedChildren === 1 ? 'child' : 'children'} dropped (the component has no slot)`);
  return parts.join(' · ');
}

/** How much of an import came from values measured in the app; empty when nothing was (web, format 1 snapshots). */
export function provenanceLine(p) {
  if (!p?.measuredNodes) return '';
  const est = Object.entries(p.inferredGroups ?? {}).filter(([, n]) => n > 0).map(([g, n]) => `${g} ${n}`);
  return `measured in the app: ${p.measuredNodes} of ${p.nodes} elements${est.length ? ` · estimated: ${est.join(', ')}` : ''}`;
}

/** @param {{ file: object, api: string, token: string, dryRun?: boolean, source?: string, userAgent?: string }} o */
export async function importMappings(o) {
  const mappings = mappingsFromFile(o.file);
  if (!mappings.length) return { applied: false, error: 'the file has no "code" section: add where each component lives, e.g. "code": { "button": { "ios": { "path": "Sources/UI/PrimaryButton.swift" } } }', plan: null };
  const h = { authorization: `Bearer ${o.token}`, 'content-type': 'application/json', 'user-agent': o.userAgent ?? 'specimo-check' };
  const who = await fetch(`${o.api}/api/v1/whoami`, { headers: h });
  if (!who.ok) throw new Error(who.status === 401 ? 'the token was rejected' : `Specimo answered ${who.status}`);
  const { projectId } = await who.json();
  // The top-level platform only labels the import; each mapping carries its own.
  const label = ['web', 'react-native', 'ios', 'android'].includes(mappings[0].platform) ? mappings[0].platform : 'web';
  const res = await fetch(`${o.api}/api/v1/projects/${projectId}/import`, { method: 'POST', headers: h, body: JSON.stringify({ platform: label, source: o.source, dryRun: !!o.dryRun, mappings }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) return { projectId, applied: false, error: body.message ?? `Specimo answered ${res.status}`, plan: body.plan ?? null };
  return { projectId, ...body };
}
