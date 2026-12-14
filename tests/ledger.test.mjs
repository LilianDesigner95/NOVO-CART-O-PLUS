import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {applyOperation,invoiceTotals,updatedInvoiceTotal,personTotals,splitCents,reconcileFinancing,validateState,inheritAllInstallments} from '../lib/ledger.mjs';import {parseNubankLines} from '../lib/importer.mjs';
const initial=()=>({schema:2,people:[{id:'a',name:'A'},{id:'b',name:'B'}],cards:[],invoices:[{id:'i',month:'2026-10',officialCents:10000,carryCents:0,transactions:[{id:'p',name:'Compra',date:'2026-09-10',amountCents:12000,allocations:[{personId:'a',amountCents:12000}]},{id:'r',name:'Estorno',date:'2026-09-15',amountCents:-2000,allocations:[{personId:'a',amountCents:-2000}]}]}]});
test('moving a refund redistributes one discount without changing the invoice',()=>{const before=initial(),after=applyOperation(before,{type:'allocate',invoiceId:'i',transactionId:'r',allocations:[{personId:'b',amountCents:-2000}]});assert.equal(invoiceTotals(before.invoices[0]).calculated,10000);assert.equal(invoiceTotals(after.invoices[0]).calculated,10000);assert.equal(personTotals(after.invoices[0],after.people)[0].total,12000);assert.equal(personTotals(after.invoices[0],after.people)[1].total,-2000);assert.equal(before.invoices[0].transactions[1].allocations[0].personId,'a')});
test('split includes every cent, for positive and negative amounts',()=>{assert.equal(splitCents(100,['a','b','c']).reduce((s,a)=>s+a.amountCents,0),100);assert.equal(splitCents(-100,['a','b','c']).reduce((s,a)=>s+a.amountCents,0),-100)});
test('processing requires a full valid allocation',()=>{const state=initial();state.invoices[0].transactions[0].allocations=[];assert.throws(()=>applyOperation(state,{type:'process',invoiceId:'i',transactionId:'p',value:true}));assert.throws(()=>applyOperation(initial(),{type:'allocate',invoiceId:'i',transactionId:'p',allocations:[{personId:'a',amountCents:13000}]}));assert.throws(()=>applyOperation(initial(),{type:'allocate',invoiceId:'i',transactionId:'r',allocations:[{personId:'a',amountCents:2000}]}))});
test('financing preserves original amounts and only bills the installment',()=>{const rows=[{id:'o',name:'Loja',amountCents:10000,totalInstallments:1,allocations:[]},{id:'c',name:'Crédito de parcelamento de compra',amountCents:-10000,allocations:[]},{id:'p',name:'Parcelamento de Compra "Loja" - Parcela 1/2',amountCents:5500,totalInstallments:2,allocations:[]}];const result=reconcileFinancing(rows);assert.equal(result[0].amountCents,10000);assert.equal(invoiceTotals({transactions:result,carryCents:0,officialCents:5500}).calculated,5500);assert.deepEqual(reconcileFinancing(result),result)});
test('PDF reader preserves identical legitimate rows and reads official summary, not offer simulation',()=>{const lines=['FATURA 16 OUT 2026','Total a pagar R$ 4.365,03','RESUMO DA FATURA ATUAL','Fatura anterior R$ 10,00','Pagamento recebido −R$ 5,00','Total a pagar R$ 36,46','TRANSAÇÕES DE 09 SET A 09 OUT','13 SET Uber - NuPay R$ 15,73','13 SET Uber - NuPay R$ 15,73'];const parsed=parseNubankLines(lines);assert.equal(parsed.transactions.length,2);assert.equal(parsed.officialCents,3646);assert.equal(parsed.carryCents,500);assert.equal(invoiceTotals(parsed).difference,0)});
test('migrated data is valid and exposes the one-cent difference instead of fabricating an adjustment',()=>{const source=fs.readFileSync(new URL('../lib/migration.ts',import.meta.url),'utf8'),seed=JSON.parse(source.slice(source.indexOf('= ')+2).trim().replace(/;$/,''));validateState(seed);assert.equal(seed.invoices[0].transactions.length,169);assert.equal(invoiceTotals(seed.invoices[0]).difference,1)});
test('previous balance can be assigned without adding it twice',()=>{const s=initial();s.invoices[0].carryCents=1000;s.invoices[0].officialCents=11000;const result=applyOperation(s,{type:'allocate',invoiceId:'i',transactionId:'__carry',allocations:[{personId:'b',amountCents:1000}]});assert.equal(invoiceTotals(result.invoices[0]).calculated,11000);assert.equal(invoiceTotals(result.invoices[0]).allocated,11000)});
test('closing requires reconciliation, complete distribution and checked entries; reopening restores editing',()=>{const s=initial();for(const t of s.invoices[0].transactions)t.processed=true;const closed=applyOperation(s,{type:'close',invoiceId:'i',at:'2026-10-14T00:00:00Z'});assert.equal(closed.invoices[0].closed,true);assert.throws(()=>applyOperation(closed,{type:'allocate',invoiceId:'i',transactionId:'p',allocations:[{personId:'b',amountCents:12000}]}));const opened=applyOperation(closed,{type:'reopen',invoiceId:'i',at:'2026-10-14T00:01:00Z'});assert.equal(opened.invoices[0].closed,false);assert.equal(applyOperation(opened,{type:'allocate',invoiceId:'i',transactionId:'p',allocations:[{personId:'b',amountCents:12000}]}).invoices[0].transactions[0].allocations[0].personId,'b')});
test('opposite unassigned amounts cannot hide pending entries at closing',()=>{const s=initial();s.invoices[0].transactions.push({id:'u1',name:'Não direcionada',amountCents:1000,allocations:[],processed:false},{id:'u2',name:'Estorno não direcionado',amountCents:-1000,allocations:[],processed:false});assert.equal(invoiceTotals(s.invoices[0]).difference,0);assert.throws(()=>applyOperation(s,{type:'close',invoiceId:'i'}));const diff=initial();diff.invoices[0].officialCents++;assert.throws(()=>applyOperation(diff,{type:'close',invoiceId:'i'}))});

test('recovers previously registered split on an already imported invoice without marking it reviewed',()=>{
 const s={schema:2,people:[{id:'a',name:'A'},{id:'b',name:'B'}],cards:[{id:'card',last4:'1234',ownerPersonId:'a'}],invoices:[
 {id:'old',month:'2026-10',officialCents:10000,carryCents:0,closed:true,transactions:[{id:'old-tx',name:'Loja XYZ - Parcela 1/4',amountCents:10000,installment:1,totalInstallments:4,cardId:'card',allocations:[{personId:'a',amountCents:6000},{personId:'b',amountCents:4000}],processed:true}]},
 {id:'next',month:'2026-11',officialCents:10000,carryCents:0,transactions:[{id:'new-tx',name:'Loja XYZ - Parcela 2/4',amountCents:10000,installment:2,totalInstallments:4,cardId:'card',allocations:[{personId:'a',amountCents:10000}],processed:false}]}]};
 const result=applyOperation(s,{type:'inherit-installments'}),tx=result.invoices[1].transactions[0];
 assert.deepEqual(tx.allocations,[{personId:'a',amountCents:6000},{personId:'b',amountCents:4000}]);
 assert.equal(tx.processed,false);assert.equal(tx.inheritedFrom.invoiceMonth,'2026-10');
 assert.deepEqual(s.invoices[1].transactions[0].allocations,[{personId:'a',amountCents:10000}]);
 assert.deepEqual(applyOperation(result,{type:'inherit-installments'}),result);
});
test('preserves explicit rateios and does not guess on ambiguous previous purchases',()=>{
 const prev={name:'Loja - Parcela 1/3',amountCents:3000,installment:1,totalInstallments:3,cardId:'c',allocations:[{personId:'a',amountCents:3000}]};
 const s={schema:2,people:[{id:'a',name:'A'},{id:'b',name:'B'}],cards:[{id:'c',last4:'4321',ownerPersonId:'a'}],invoices:[
 {id:'i1',month:'2026-10',officialCents:6000,carryCents:0,transactions:[{...prev,id:'p1'},{...prev,id:'p2'}]},
 {id:'i2',month:'2026-11',officialCents:6000,carryCents:0,transactions:[
 {id:'x',name:'Loja - Parcela 2/3',amountCents:3000,installment:2,totalInstallments:3,cardId:'c',allocations:[],processed:false},
 {id:'y',name:'Loja - Parcela 2/3',amountCents:3000,installment:2,totalInstallments:3,cardId:'c',allocations:[{personId:'b',amountCents:3000}],manual:true}]}]};
 const r=inheritAllInstallments(structuredClone(s));
 assert.deepEqual(r.invoices[1].transactions[0].allocations,[]);
 assert.deepEqual(r.invoices[1].transactions[1].allocations,[{personId:'b',amountCents:3000}]);
});

test('post-close refund updates only payable total, preserving official bank reconciliation and allocations',()=>{const s=initial();s.invoices[0].closed=true;const original=invoiceTotals(s.invoices[0]);const next=applyOperation(s,{type:'record-post-close-adjustment',invoiceId:'i',adjustment:{id:'adj1',amountCents:-3013,date:'2026-12-10',description:'Estorno apos fechamento'}});assert.equal(next.invoices[0].officialCents,10000);assert.equal(invoiceTotals(next.invoices[0]).calculated,original.calculated);assert.equal(updatedInvoiceTotal(next.invoices[0]),6987);assert.deepEqual(next.invoices[0].transactions,s.invoices[0].transactions);assert.equal(updatedInvoiceTotal(applyOperation(next,{type:'void-post-close-adjustment',invoiceId:'i',adjustmentId:'adj1'}).invoices[0]),10000)})

test('merchant trailing hyphen is not a negative currency sign',()=>{
 const lines=['FATURA 16 DEZ 2026','RESUMO DA FATURA ATUAL','Fatura anterior R$ 4.161,73','Pagamento recebido −R$ 4.374,74','Total a pagar R$ 3.924,09','TRANSAÇÕES DE 09 NOV A 09 DEZ','02 DEZ •••• 6688 Fifabr - R$ 166,00','07 DEZ Crédito de parcelamento de compra −R$ 166,00','16 NOV Parcelamento de Compra "Fifabr -" - Parcela 1/3 R$ 62,17'];
 const parsed=parseNubankLines(lines);const original=parsed.transactions.find(t=>t.name==='Fifabr -');
 assert.equal(original.amountCents,16600);
 assert.equal(parsed.transactions.find(t=>t.name==='Crédito de parcelamento de compra').amountCents,-16600);
 assert.equal(original.compensationRole,'financed-original');
 assert.equal(parsed.transactions.find(t=>t.name==='Crédito de parcelamento de compra').compensationRole,'financing-credit');
 assert.equal(invoiceTotals(parsed).calculated,-15084);
});
test('repair a uniquely identified misread FIFA charge without fabricating bank transactions or changing split installments',()=>{
 const s=initial();s.people.push({id:'l',name:'Lilian'});s.invoices[0]={id:'i',month:'2026-12',officialCents:389396,carryCents:-21301,transactions:[
 {id:'o',name:'Fifabr',date:'2026-12-02',sourceLast4:'6688',amountCents:-16600,installment:1,totalInstallments:1,allocations:[{personId:'l',amountCents:-16600}],processed:true},
 {id:'c',name:'Crédito de parcelamento de compra',date:'2026-12-07',amountCents:-16600,installment:1,totalInstallments:1,allocations:[{personId:'l',amountCents:-16600}],processed:true},
 {id:'p',name:'Parcelamento de Compra "Fifabr -" - Parcela 1/3',date:'2026-11-16',amountCents:6217,installment:1,totalInstallments:3,allocations:[{personId:'l',amountCents:6217}],processed:true},
 {id:'rest',name:'Demais gastos e creditos',date:'2026-12-05',amountCents:381293,installment:1,totalInstallments:1,allocations:[{personId:'a',amountCents:381293}],processed:true}
 ]};
 // Before: -16600 -16600 +6217 +381293 -21301 = 333009; adjust other items to exact screenshot.
 s.invoices[0].transactions[3].amountCents=407493;
 s.invoices[0].transactions[3].allocations=[{personId:'a',amountCents:407493}];
 assert.equal(invoiceTotals(s.invoices[0]).calculated,359209);
 const fixed=applyOperation(s,{type:'repair-december-fifa',invoiceId:'i'});
 const i=fixed.invoices[0];
 assert.equal(i.officialCents,392409);
 assert.equal(invoiceTotals(i).calculated,392409);
 assert.equal(invoiceTotals(i).difference,0);
 assert.equal(i.transactions.find(t=>t.id==='o').amountCents,16600);
 assert.equal(i.transactions.find(t=>t.id==='o').compensationRole,'financed-original');
 assert.equal(i.transactions.find(t=>t.id==='c').compensationRole,'financing-credit');
 assert.deepEqual(i.transactions.find(t=>t.id==='p').allocations,[{personId:'l',amountCents:6217}]);
 assert.deepEqual(s.invoices[0].transactions[0].allocations,[{personId:'l',amountCents:-16600}]);
 assert.throws(()=>applyOperation(fixed,{type:'repair-december-fifa',invoiceId:'i'}));
});

test('PDF preserves bank payment as pending identification without double counting it as a transaction',()=>{
 const lines=['FATURA 16 JAN 2027','RESUMO DA FATURA ATUAL','Fatura anterior R$ 500,00','Pagamento recebido −R$ 500,00','Total a pagar R$ 114,00','TRANSAÇÕES DE 09 DEZ A 09 JAN','02 JAN Compra R$ 114,00','03 JAN Pagamento em 03 JAN −R$ 114,00'];
 const parsed=parseNubankLines(lines);
 assert.equal(parsed.transactions.length,1);
 assert.equal(parsed.transactions[0].amountCents,11400);
 assert.equal(parsed.bankPayments.length,1);
 assert.equal(parsed.bankPayments[0].amountCents,11400);
 assert.equal(invoiceTotals(parsed).difference,0);
});
