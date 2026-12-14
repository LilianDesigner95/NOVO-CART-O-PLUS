import test from 'node:test';import assert from 'node:assert/strict';
import {applyOperation,invoiceTotals,validateState} from '../lib/ledger.mjs';
import {paymentBalance,reviewAlerts,installmentForecast,prepaymentReconciliation} from '../lib/finance-tools.mjs';
const at='2026-10-14T12:00:00Z';
const seed=()=>({schema:2,people:[{id:'a',name:'Ana'},{id:'b',name:'Bia'}],cards:[],invoices:[{id:'i',month:'2026-12',officialCents:9000,carryCents:0,transactions:[{id:'p',name:'Loja',date:'2026-12-01',amountCents:10000,installment:2,totalInstallments:4,allocations:[{personId:'a',amountCents:10000}],processed:true},{id:'r',name:'Estorno',date:'2026-12-02',amountCents:-1000,allocations:[{personId:'a',amountCents:-1000}],processed:true}]}]});
const pay=(s,value=4000)=>applyOperation(s,{type:'payment',invoiceId:'i',payment:{id:'pay',personId:'a',amountCents:value,date:'2026-12-03',method:'Pix'}});
test('partial payments, excess and cancellation preserve the invoice and processing',()=>{const s=pay(seed());assert.equal(paymentBalance(s.invoices[0],'a').due,5000);assert.equal(invoiceTotals(s.invoices[0]).calculated,9000);assert.equal(s.invoices[0].transactions[0].processed,true);const excess=pay(seed(),10000);assert.equal(paymentBalance(excess.invoices[0],'a').credit,1000);const voided=applyOperation(s,{type:'void-payment',invoiceId:'i',paymentId:'pay',at});assert.equal(paymentBalance(voided.invoices[0],'a').due,9000);assert.equal(voided.invoices[0].payments.length,1);assert.throws(()=>pay(seed(),-1));assert.throws(()=>pay(seed(),1.5));const invalid=seed();invalid.invoices[0].payments=[{id:'bad',personId:'a',amountCents:100,date:'2026-02-30'}];assert.throws(()=>validateState(invalid));});
test('undo restores allocation and processing, rejects a later edit, and works after reload',()=>{let s=applyOperation(seed(),{type:'allocate',invoiceId:'i',transactionId:'p',allocations:[{personId:'b',amountCents:10000}],editId:'edit',at});s=JSON.parse(JSON.stringify(s));const undone=applyOperation(s,{type:'undo-edit',invoiceId:'i',editId:'edit',at});assert.equal(undone.invoices[0].transactions[0].allocations[0].personId,'a');assert.equal(undone.invoices[0].transactions[0].processed,true);assert.equal(invoiceTotals(undone.invoices[0]).calculated,9000);const changed=applyOperation(s,{type:'process',invoiceId:'i',transactionId:'p',value:true,editId:'new',at});assert.throws(()=>applyOperation(changed,{type:'undo-edit',invoiceId:'i',editId:'edit',at}));});
test('alerts keep legitimate repeated rows and reviewing does not change amounts',()=>{const s=seed();s.invoices[0].transactions.push({...s.invoices[0].transactions[0],id:'copy'});const alerts=reviewAlerts(s.invoices[0],s);assert.equal(alerts.filter(a=>a.kind==='duplicate').length,1);assert.equal(alerts.filter(a=>a.kind==='refund').length,1);const next=applyOperation(s,{type:'review-alert',invoiceId:'i',alertId:alerts[0].id,at});assert.equal(next.invoices[0].transactions.length,3);assert.equal(invoiceTotals(next.invoices[0]).calculated,19000);assert.ok(reviewAlerts(next.invoices[0],next)[0].reviewed);});
test('forecast rolls into next year and preserves two identical legitimate installments',()=>{const s=seed();s.invoices[0].transactions.push({...s.invoices[0].transactions[0],id:'copy'});const f=installmentForecast(s.invoices[0]);assert.deepEqual(f.map(m=>m.month),['2027-01','2027-02']);assert.equal(f[0].total,20000);assert.equal(f[0].rows[0].installment,3);assert.equal(f[1].rows[0].installment,4);assert.equal(s.invoices[0].transactions[0].installment,2);});
test('closing snapshots survive names, reallocation and reclosure; receipts remain possible while closed',()=>{let s=applyOperation(seed(),{type:'close',invoiceId:'i',at});s=pay(s);assert.equal(paymentBalance(s.invoices[0],'a').due,5000);s=applyOperation(s,{type:'reopen',invoiceId:'i',at});s=applyOperation(s,{type:'person',person:{id:'a',name:'Novo nome'}});s=applyOperation(s,{type:'allocate',invoiceId:'i',transactionId:'p',allocations:[{personId:'b',amountCents:10000}],editId:'edit',at});assert.equal(s.invoices[0].closings[0].people[0].name,'Ana');assert.equal(s.invoices[0].closings[0].people[0].total,9000);s=applyOperation(s,{type:'process',invoiceId:'i',transactionId:'p',value:true});s=applyOperation(s,{type:'close',invoiceId:'i',at:'2026-10-14T13:00:00Z'});assert.equal(s.invoices[0].closings.length,2);assert.equal(s.invoices[0].closings[1].people[1].total,10000);assert.throws(()=>applyOperation(s,{type:'undo-edit',invoiceId:'i',editId:'edit',at}));});

test('one bank prepayment can cover two identical purchases without changing invoice totals or person receipts',()=>{
 const s=seed();s.invoices[0].transactions=[
 {id:'fb1',name:'Facebook',date:'2026-12-01',amountCents:11400,allocations:[{personId:'a',amountCents:11400}],processed:true},
 {id:'fb2',name:'Facebook',date:'2026-12-02',amountCents:11400,allocations:[{personId:'a',amountCents:11400}],processed:true},
 {id:'bank',name:'Antecipação no banco',date:'2026-12-03',amountCents:-23264,allocations:[],processed:false}];
 s.invoices[0].officialCents=-464;
 const entry={id:'early1',transactionIds:['fb1','fb2'],amountCents:22800,bankCents:23264,date:'2026-12-03',note:'Facebook'};
 const before=invoiceTotals(s.invoices[0]).calculated;
 const next=applyOperation(s,{type:'record-prepayment',invoiceId:'i',prepayment:entry});
 assert.equal(invoiceTotals(next.invoices[0]).calculated,before);
 assert.equal(next.invoices[0].transactions.length,3);
 assert.deepEqual(next.invoices[0].transactions,s.invoices[0].transactions);
 assert.equal(next.invoices[0].payments?.length||0,0);
 assert.deepEqual(prepaymentReconciliation(next.invoices[0],entry),{purchasesCents:22800,bankCents:23264,differenceCents:464});
 assert.throws(()=>applyOperation(next,{type:'record-prepayment',invoiceId:'i',prepayment:{...entry,id:'early2'}}),/já está vinculada/);
 const canceled=applyOperation(next,{type:'void-prepayment',invoiceId:'i',prepaymentId:'early1',at:'2026-12-04T00:00:00Z'});
 assert.equal(canceled.invoices[0].prepayments[0].voidedAt,'2026-12-04T00:00:00Z');
 assert.equal(invoiceTotals(canceled.invoices[0]).calculated,before);
});
test('prepayment refuses mismatched totals, nonexistent purchases and duplicate transaction IDs',()=>{
 const s=seed();const entry={id:'pre',transactionIds:['p'],amountCents:10000,date:'2026-12-03'};
 assert.doesNotThrow(()=>applyOperation(s,{type:'record-prepayment',invoiceId:'i',prepayment:entry}));
 for(const bad of [{...entry,amountCents:9999},{...entry,transactionIds:['p','p']},{...entry,transactionIds:['absent']}]){
 assert.throws(()=>applyOperation(s,{type:'record-prepayment',invoiceId:'i',prepayment:bad}));
 }
});

test('bank prepayment reduces person outstanding only once, not bank official total',()=>{
 const s=seed();s.invoices[0].transactions=[
 {id:'fb1',name:'Facebook',date:'2026-11-14',amountCents:11400,allocations:[{personId:'a',amountCents:11400}],processed:true},
 {id:'fb2',name:'Facebook',date:'2026-11-17',amountCents:11400,allocations:[{personId:'a',amountCents:11400}],processed:true}];s.invoices[0].officialCents=22800;
 const before=invoiceTotals(s.invoices[0]).calculated;
 const linked=applyOperation(s,{type:'record-prepayment',invoiceId:'i',prepayment:{id:'fbpaid',transactionIds:['fb1','fb2'],amountCents:22800,date:'2026-11-19'}});
 assert.equal(paymentBalance(linked.invoices[0],'a').total,22800);
 assert.equal(paymentBalance(linked.invoices[0],'a').bankPaid,22800);
 assert.equal(paymentBalance(linked.invoices[0],'a').due,0);
 assert.equal(paymentBalance(linked.invoices[0],'b').bankPaid,0);
 assert.equal(invoiceTotals(linked.invoices[0]).calculated,before);
 assert.equal(linked.invoices[0].payments?.length||0,0);
 const canceled=applyOperation(linked,{type:'void-prepayment',invoiceId:'i',prepaymentId:'fbpaid',at});
 assert.equal(paymentBalance(canceled.invoices[0],'a').due,22800);
});
test('bank prepayment splits with existing allocations and never guesses missing ones',()=>{
 const s=seed();s.invoices[0].transactions=[{id:'f',name:'Compra partilhada',date:'2026-12-01',amountCents:10000,allocations:[{personId:'a',amountCents:6000},{personId:'b',amountCents:4000}]}];s.invoices[0].officialCents=10000;
 const result=applyOperation(s,{type:'record-prepayment',invoiceId:'i',prepayment:{id:'pre',transactionIds:['f'],amountCents:10000,date:'2026-12-02'}});
 assert.equal(paymentBalance(result.invoices[0],'a').bankPaid,6000);
 assert.equal(paymentBalance(result.invoices[0],'b').bankPaid,4000);
 const unknown=structuredClone(result);unknown.invoices[0].transactions[0].allocations=[];
 assert.equal(paymentBalance(unknown.invoices[0],'a').bankPaid,0);
});

test('prepayment cannot double count a purchase that already has a linked refund',()=>{
 const s=seed();s.invoices[0].transactions[1].refundPurchaseId='p';s.invoices[0].transactions[1].refundPurchaseInvoiceId='i';
 assert.throws(()=>applyOperation(s,{type:'record-prepayment',invoiceId:'i',prepayment:{id:'double',transactionIds:['p'],amountCents:10000,date:'2026-12-02'}}),/estorno vinculado/);
});

test('imported bank prepayment asks which purchase and rejects any mismatched or repeated link',()=>{
 const s=seed();s.invoices[0].bankPayments=[{id:'bank',date:'2026-12-03',amountCents:10000,description:'Pagamento em 03 DEZ'}];s.invoices[0].officialCents=9000;
 const valid={id:'linked',transactionIds:['p'],amountCents:10000,date:'2026-12-03',bankPaymentId:'bank'};
 const paid=applyOperation(s,{type:'record-prepayment',invoiceId:'i',prepayment:valid});
 assert.equal(paymentBalance(paid.invoices[0],'a').bankPaid,10000);
 assert.equal(invoiceTotals(paid.invoices[0]).calculated,invoiceTotals(s.invoices[0]).calculated);
 assert.throws(()=>applyOperation(s,{type:'record-prepayment',invoiceId:'i',prepayment:{...valid,amountCents:9999}}),/não confere|corresponder/);
 assert.throws(()=>applyOperation(paid,{type:'record-prepayment',invoiceId:'i',prepayment:{...valid,id:'again'}}),/já está vinculada|já foi identificado/);
});
