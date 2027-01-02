import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import {budget,triage} from '../dashboard/progress.mjs'

// Exercise the actual DOM builder without loading the rest of the administration app.
test('dashboard groups reasons and dependencies, links only to the approved project and confirms retries',async()=>{
  const source=fs.readFileSync(new URL('../dashboard/app.js',import.meta.url),'utf8')
  const section=source.slice(source.indexOf('function showCycle('),source.indexOf("for(const op of ['start'"))
  const el=(tag,textContent)=>({tag,textContent,children:[],append(...items){this.children.push(...items)},replaceChildren(...items){this.children=items}})
  const nodes={},calls=[]
  const context={el,$:id=>nodes[id]??=el('div'),snapshot:{project:'team/demo'},stages:{},confirm:()=>true,current:()=>true,
    operation:(label,fn)=>({label,fn}),ops:async(op,b)=>calls.push([op,b.issue,b.repo,b.confirm]),measure:async()=>{}}
  vm.runInNewContext(section,context)
  const rows=triage([{number:1,priority:0,reason:''},{number:2,priority:1,reason:'Vorgänger offen',dependencies:[{number:1,state:'open'}]},
    {number:3,priority:1,reason:'Abhängigkeitszyklus',dependencies:[{number:3,state:'cycle'}]},
    {number:4,priority:2,reason:'Explizit blockiert',manualUnlock:true,dependencies:[{number:7,state:'completed'}]}],{})
  context.showCycle({available:true,writable:true,configured:true,status:'active',budget,triage:rows,
    items:[{number:5,pr:6,stage:'hold',reason:'Kein Fortschritt',attempt:3,rounds:4}]})
  const tree=nodes['#cycleDetails'],text=JSON.stringify(tree)
  for(const word of ['Startbereit','Wartet auf Vorgänger','Zyklus','Sperre in GitHub prüfen','P0','Kein Fortschritt','3 Korrekturen'])assert.ok(text.includes(word))
  const children=tree.children.flatMap(row=>row.children),links=children.filter(n=>n.tag==='a')
  assert.ok(links.every(a=>a.href.startsWith('https://github.com/team/demo/')&&a.rel==='noopener noreferrer'))
  assert.ok(links.some(a=>a.href.endsWith('/pull/6/checks')))
  const retry=children.filter(n=>n.fn);assert.equal(retry.length,1);context.confirm=()=>false;await retry[0].fn();assert.deepEqual(calls,[])
  context.confirm=()=>true;await retry[0].fn();assert.deepEqual(calls,[['retry',5,'team/demo',true]])
  context.showCycle({status:'locked',notice:'Journal prüfen'});assert.equal(nodes['#cycleNotice'].textContent,'Journal prüfen')
})
