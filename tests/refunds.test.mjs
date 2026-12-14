import test from 'node:test';import assert from 'node:assert/strict';
import {reconcileRefunds,linkRefund,refundInfo,refundCandidates,refundReviewQueue,creditsForPurchase} from '../lib/refunds.mjs';
import {invoiceTotals,invoiceReview,applyOperation} from '../lib/ledger.mjs';
const row=(id,amountCents,name='Uber - NuPay',date='2026-09-19',allocations=[])=>({id,name,date,amountCents,channel:'nupay',allocations,processed:false});
const state=rows=>({schema:2,people:[{id:'a',name:'Ana'},{id:'b',name:'Bia'}],cards:[],invoices:[{id:'i',month:'2026-10',officialCents:rows.reduce((s,t)=>s+t.amountCents,0),carryCents:0,transactions:rows}]});
test('same-day integral refund is automatic, idempotent and leaves no distribution pending',()=>{const s=state([row('p',1611),row('c',-1611,'Estorno de Uber - NuPay')]),n=reconcileRefunds(s);assert.equal(n.invoices[0].transactions[0].refundSettled,true);assert.equal(invoiceReview(n.invoices[0]).unassignedCount,0);assert.equal(invoiceTotals(n.invoices[0]).calculated,0);assert.equal(invoiceTotals(n.invoices[0]).credits,-1611);assert.deepEqual(reconcileRefunds(n),n);assert.equal(refundInfo(n,n.invoices[0],n.invoices[0].transactions[0]).remaining,0);});
test('equal date/value alone cannot cancel a different merchant or card',()=>{assert.ok(!reconcileRefunds(state([row('p',1611,'Outra loja'),row('c',-1611,'Estorno de Uber - NuPay')])).invoices[0].transactions[0].refundSettled);const s=state([row('p',1611),row('c',-1611,'Estorno de Uber - NuPay')]);s.cards=[{id:'one',last4:'1111'},{id:'two',last4:'2222'}];s.invoices[0].transactions[0].cardId='one';s.invoices[0].transactions[1].cardId='two';assert.ok(!reconcileRefunds(s).invoices[0].transactions[0].refundSettled);});
test('ambiguous repeated charges stay available for review; a free zero-net pair may settle without changing manual allocations',()=>{const s=state([row('p1',1611),row('p2',1611),row('c',-1611,'Estorno de Uber - NuPay')]);assert.ok(!reconcileRefunds(s).invoices[0].transactions[0].refundSettled);const mixed=state([row('p1',1611,undefined,undefined,[{personId:'a',amountCents:1611}]),row('c1',-1611,'Estorno de Uber - NuPay',undefined,[{personId:'b',amountCents:-1611}]),row('p2',1611),row('c2',-1611,'Estorno de Uber - NuPay')]);const n=reconcileRefunds(mixed);assert.equal(n.invoices[0].transactions[2].refundSettled,true);assert.equal(n.invoices[0].transactions[3].refundPurchaseId,'p2');assert.deepEqual(n.invoices[0].transactions[1].allocations,mixed.invoices[0].transactions[1].allocations);});
test('partial and later refunds are suggested, linked on review and never deducted twice',()=>{const s=state([row('p',10001,'Loja','2026-09-01',[{personId:'a',amountCents:5001},{personId:'b',amountCents:5000}]),row('c',-3000,'Estorno de Loja','2026-09-05')]);assert.equal(refundCandidates(s,s.invoices[0],s.invoices[0].transactions[1]).length,1);assert.ok(!reconcileRefunds(s).invoices[0].transactions[1].refundPurchaseId);const n=linkRefund(s,{invoiceId:'i',transactionId:'c',purchaseInvoiceId:'i',purchaseId:'p'});assert.equal(refundInfo(n,n.invoices[0],n.invoices[0].transactions[0]).remaining,7001);assert.equal(n.invoices[0].transactions[1].allocations.reduce((sum,a)=>sum+a.amountCents,0),-3000);assert.equal(invoiceTotals(n.invoices[0]).calculated,7001);const processed=applyOperation(n,{type:'process',invoiceId:'i',transactionId:'c',value:true});assert.equal(processed.invoices[0].transactions[1].processed,true);assert.deepEqual(reconcileRefunds(processed),processed);});
test('multiple partial refunds cannot exceed the original; closed invoices keep their saved state',()=>{let s=state([row('p',10000,'Loja'),row('c1',-6000,'Estorno de Loja'),row('c2',-5000,'Estorno de Loja')]);s=linkRefund(s,{invoiceId:'i',transactionId:'c1',purchaseInvoiceId:'i',purchaseId:'p'});assert.throws(()=>linkRefund(s,{invoiceId:'i',transactionId:'c2',purchaseInvoiceId:'i',purchaseId:'p'}));s.invoices[0].closed=true;assert.deepEqual(reconcileRefunds(s),s);});

test('finder skips financing and bank carry, suggests only ordinary refund, and keeps bank totals',()=>{
 const s=state([
 row('o',16600,'Fifabr -','2026-12-02'),
 row('c',-16600,'Crédito de parcelamento de compra','2026-12-07'),
 row('carryplus',1,'Saldo restante da fatura anterior','2026-11-16'),
 row('carryminus',-1,'Saldo restante da fatura anterior','2026-11-16'),
 row('p',5000,'Loja','2026-11-17',[{personId:'a',amountCents:3000},{personId:'b',amountCents:2000}]),
 row('r',-2500,'Estorno de Loja','2026-11-20')
 ]);
 s.invoices[0].month='2026-12';
 const queue=refundReviewQueue(s,s.invoices[0]);
 assert.deepEqual(queue.map(q=>q.credit.id),['r']);
 assert.equal(queue[0].kind,'suggestion');
 assert.equal(queue[0].suggested.transaction.id,'p');
 const linked=linkRefund(s,{invoiceId:'i',transactionId:'r',purchaseInvoiceId:'i',purchaseId:'p'});
 assert.equal(linked.invoices[0].transactions.find(t=>t.id==='r').allocations.reduce((sum,a)=>sum+a.amountCents,0),-2500);
 assert.equal(refundReviewQueue(linked,linked.invoices[0]).length,0);
 assert.equal(invoiceTotals(linked.invoices[0]).calculated,invoiceTotals(s.invoices[0]).calculated);
});

test('purchase-side refund search excludes prepayments and financing credits',()=>{
 const s=state([
 row('purchase',11400,'Facebk *Vendor','2026-11-14',[{personId:'a',amountCents:11400}]),
 row('another',11400,'Facebk *Other','2026-11-17',[{personId:'a',amountCents:11400}]),
 row('unrelated',-11400,'Estorno de Outra loja','2026-11-19'),
 row('refund',-11400,'Estorno de Facebk *Vendor','2026-11-19'),
 row('financing',-11400,'Crédito de parcelamento de compra','2026-11-19')
 ]);
 s.invoices[0].prepayments=[{id:'advance',transactionIds:['purchase','another'],amountCents:22800,date:'2026-11-19'}];
 const possible=creditsForPurchase(s,s.invoices[0],s.invoices[0].transactions[0]);
 assert.deepEqual(possible.map(p=>p.credit.id),['refund']);
 assert.equal(possible[0].sameCard,true);
 const linked=linkRefund(s,{type:'link-refund',invoiceId:'i',transactionId:'refund',purchaseInvoiceId:'i',purchaseId:'purchase'});
 assert.equal(creditsForPurchase(linked,linked.invoices[0],linked.invoices[0].transactions[0]).length,0);
 assert.equal(invoiceTotals(linked.invoices[0]).calculated,invoiceTotals(s.invoices[0]).calculated);
});

test('confirmed purchase-side refund transfers discount to its original owner without changing the bank total',()=>{
 const s=state([row('p',10000,'Loja','2026-09-01',[{personId:'a',amountCents:6000},{personId:'b',amountCents:4000}]),row('c',-4000,'Estorno de Loja','2026-09-05',[{personId:'b',amountCents:-4000}])]);
 const before=invoiceTotals(s.invoices[0]).calculated;
 const next=linkRefund(s,{type:'link-refund',invoiceId:'i',transactionId:'c',purchaseInvoiceId:'i',purchaseId:'p',applyPurchaseAllocation:true});
 const credit=next.invoices[0].transactions[1];
 assert.deepEqual(credit.allocations,[{personId:'a',amountCents:-2400},{personId:'b',amountCents:-1600}]);
 assert.equal(invoiceTotals(next.invoices[0]).calculated,before);
 assert.equal(credit.processed,false);
 assert.deepEqual(s.invoices[0].transactions[1].allocations,[{personId:'b',amountCents:-4000}]);
});
test('confirmed purchase-side refund refuses double benefit with an existing advance',()=>{
 const s=state([row('p',10000,'Loja','2026-09-01',[{personId:'a',amountCents:10000}]),row('c',-10000,'Estorno de Loja','2026-09-05')]);
 s.invoices[0].prepayments=[{id:'paid',transactionIds:['p'],amountCents:10000,date:'2026-09-03'}];
 assert.throws(()=>linkRefund(s,{invoiceId:'i',transactionId:'c',purchaseInvoiceId:'i',purchaseId:'p',applyPurchaseAllocation:true}),/antecipado/);
});
