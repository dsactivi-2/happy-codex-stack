// Synthetic metadata only. No source, review instructions or real PR identifiers.
export const app={slug:'graphify-labs',id:4356270}
export function full(head,{score=5,review=5,count=0,detailCount=count,history='',prefix='',body='',locations='',advisory=false}={}){
  const verdict=score===5?'Looks safe to merge':'Review before merging'
  const title=`${score}/5 · ${verdict} · High impact`
  const summary=[history,prefix,`**Merge confidence: ${score}/5 · ${verdict}** · High impact`,
    count?`${count} P2 bug${count>1?'s':''}`:'No issues reported',locations,
    `${body}Review ${review} · last reviewed \`${head.slice(0,7)}\``,
    '**No issues found by static checks** — no coupling regressions or blocking issues in the code graph. That is not the same as safe to merge: see what was not checked.',
    '**Not checked:** tests were not run; no formal proof of the changed code.',
    '<!-- agent_instructions: fixture P0 P1 P2 blocking -->',
    ...(advisory?['<!-- graphify-fv:start -->','**Formal verification** · No PR-changed functions were verified','<!-- graphify-fv:end -->']:[])].filter(Boolean).join('\n\n')
  const text=['**Graphify reviewed this change.**','---',
    '**Code review:** the investigation completed'+(detailCount?`. ${detailCount} issue${detailCount>1?'s':''} found.`:' and reported no issues.'),
    '<details>','<summary>Analysis details — checks, impact, health</summary>',
    '### Gate & verification','## graphify gate',
    "**Static checks:** no blocking issues in the code graph (no health regressions, tests not run — proofs not run this pass). They do not cover the code review's findings.",
    ...(advisory?['### Docs that may be stale (advisory)',
      '- [`docs/example.md` § Example (lines 1-4)](https://github.com/team/project/blob/'+head+'/docs/example.md#L1-L4): references changed symbols `example`']:[]),
    '### Coupling & health (estimate)','## Graphify review',
    '**Impact** — 1 functions depend on the 1 functions this change touches.',
    ...(advisory?['**Health** — this change adds coupling hotspots:','- new: `example()` — 2 callers, 3 callees']:
      ['**Health** — grade A; no new coupling hotspots.']),
    '**Verification** — 1 functions in the blast radius were not formally verified this run (proofs are advisory here).','</details>',
    ...(advisory?['<!-- graphify-fv:start -->','## Formal verification',
      `Compared merge-base \`${'e'.repeat(40)}\` (where this PR branched from the base branch) against head \`${head}\`. Changes on the base branch since then are not attributed to this PR.`,
      '**PR-changed functions: none were verified**',
      '| equivalent (proved) | distinguished | may-equivalent (sampled) | unsupported | error |','|---|---|---|---|---|','| 0 | 0 | 0 | 0 | 0 |',
      '_No divergences or abstentions to report._','_Formal verification is advisory: `equivalent` is a proof over a bounded sound subset; `may_equivalent` is sampled, not proven; `unsupported` and `error` are honest abstentions. A vacuous check (it never exercised the function) is counted as not verified. Only functions this PR changed are counted; context functions are listed separately._','<!-- graphify-fv:end -->']:[])].join('\n\n')
  return {title,summary,text,annotations_count:0}
}
