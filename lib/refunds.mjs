// Refund links preserve the original positive and negative statement amounts.
const clean=v=>String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
export const refundMerchant=t=>clean(t.name).replace(/^(estorno|credito|reembolso|devolucao)(?:\s+(de|da|do))?\s*/, '').replace(/\s*-?\s*parcela\s*\d+\s*\/\s*\d+\s*$/,'').replace(/^["“]|["”]$/g,'').replace(/\s+/g,' ');
// Keep financing and bank adjustments separate from genuine refunds.
export function eligibleRefund(t,invoice){
 if(!t||t.amountCents>=0||t.compensationRole||t.refundPurchaseId||t.refundSettled)return false;
 const name=clean(t.name);
 if(name==='credito de parcelamento de compra'||name==='saldo restante da fatura anterior')return false;
 if(invoice?.month==='2026-12'&&/^(fifabr|fifabr -)$/.test(name)&&t.amountCents===-16600)return false;
 return true;
}
export function creditsForPurchase(state,invoice,purchase){
 if(!state||!invoice||!purchase||purchase.amountCents<=0||purchase.compensationRole)return [];
 const merchant=refundMerchant(purchase);
 const used=state.invoices.flatMap(i=>i.transactions).filter(t=>t.refundPurchaseId===purchase.id&&t.refundPurchaseInvoiceId===invoice.id).reduce((sum,t)=>sum-t.amountCents,0);
 const available=purchase.amountCents-used;
 if(available<=0)return [];
 return (invoice.transactions||[]).filter(t=>eligibleRefund(t,invoice)&&t.date>=purchase.date&&refundMerchant(t)===merchant&&-t.amountCents<=available).map(credit=>({
  credit,sameCard:contextMatches(purchase,credit,state),sameValue:-credit.amountCents===available
 })).sort((a,b)=>Number(b.sameCard)-Number(a.sameCard)||Number(b.sameValue)-Number(a.sameValue)||a.credit.date.localeCompare(b.credit.date));
}
export function refundReviewQueue(state,invoice){
 if(!state||!invoice)return [];
 return (invoice.transactions||[]).filter(t=>eligibleRefund(t,invoice)).map(credit=>{
  const candidates=refundCandidates(state,invoice,credit);
  const sameCard=candidates.filter(c=>c.sameContext);
  return {credit,candidates,suggested:sameCard.length===1?sameCard[0]:null,kind:sameCard.length===1?'suggestion':sameCard.length>1?'ambiguous':candidates.length?'needs-confirmation':'not-found'};
 });
}
const cardOf=(t,state)=>state.cards.find(c=>c.id===t.cardId)?.last4||t.sourceLast4||'';
function contextMatches(a,b,state){const ca=cardOf(a,state),cb=cardOf(b,state);if(ca&&cb)return ca===cb;if(ca||cb)return false;return !!a.channel&&a.channel!=='unknown'&&a.channel===b.channel;}
export function refundCandidates(state,invoice,credit){if(!eligibleRefund(credit,invoice))return [];const merchant=refundMerchant(credit);if(!merchant)return [];return state.invoices.flatMap(i=>i.transactions.filter(t=>t.amountCents>0&&!t.compensationRole&&t.date<=credit.date&&refundMerchant(t)===merchant).map(t=>{const refunded=state.invoices.flatMap(x=>x.transactions).filter(c=>c.id!==credit.id&&c.refundPurchaseId===t.id&&c.refundPurchaseInvoiceId===i.id).reduce((s,c)=>s-c.amountCents,0);return {invoiceId:i.id,transaction:t,availableCents:t.amountCents-refunded,sameContext:contextMatches(t,credit,state),sameDay:t.date===credit.date,sameInvoice:i.id===invoice.id}})).filter(c=>c.availableCents>=-credit.amountCents).sort((a,b)=>Number(b.sameContext)-Number(a.sameContext)||Number(b.sameDay)-Number(a.sameDay));}
const allocationsMatch=(purchase,credit)=>{const a=purchase.allocations||[],b=credit.allocations||[];return a.length===b.length&&a.every(x=>b.some(y=>y.personId===x.personId&&y.amountCents===-x.amountCents))};
function refundAllocation(purchase,amount){const a=purchase.allocations||[];if(a.reduce((s,x)=>s+x.amountCents,0)!==purchase.amountCents)return null;const parts=a.map(x=>({personId:x.personId,amountCents:-Math.floor(amount*x.amountCents/purchase.amountCents)}));let remaining=amount+parts.reduce((s,x)=>s+x.amountCents,0);for(let i=0;remaining;i=(i+1)%parts.length,remaining--)parts[i].amountCents--;return parts.filter(x=>x.amountCents);}
export function reconcileRefunds(current){const state=structuredClone(current);for(const i of state.invoices){if(i.closed)continue;for(const t of i.transactions){delete t.refundSettled;if(t.amountCents>=0||t.compensationRole)continue;if(!t.refundPurchaseId){const candidates=refundCandidates(state,i,t),exact=candidates.filter(c=>c.sameInvoice&&c.sameContext&&c.sameDay&&c.availableCents===-t.amountCents&&c.transaction.amountCents===-t.amountCents),assigned=t.allocations||[];const compatible=assigned.length?exact.filter(c=>allocationsMatch(c.transaction,t)):exact.filter(c=>!(c.transaction.allocations||[]).length);const safe=compatible.length?compatible:assigned.length?[]:exact;const competing=i.transactions.filter(c=>!c.refundPurchaseId&&c.amountCents===t.amountCents&&!c.compensationRole&&c.date===t.date&&refundMerchant(c)===refundMerchant(t)&&contextMatches(c,t,state)&&JSON.stringify(c.allocations||[])===JSON.stringify(t.allocations||[]));if(safe.length===1&&competing.length===1){const p=safe[0].transaction;
t.refundPurchaseId=p.id;t.refundPurchaseInvoiceId=i.id;t.refundLinkMode='automatic';}}if(t.refundPurchaseId){const original=state.invoices.find(x=>x.id===t.refundPurchaseInvoiceId)?.transactions.find(x=>x.id===t.refundPurchaseId);if(!original)continue;t.refundOriginConfirmed=true;if(!(t.allocations||[]).length||t.refundAllocationAuto&&!t.manual){const a=refundAllocation(original,-t.amountCents);if(a&&JSON.stringify(a)!==JSON.stringify(t.allocations||[])){t.allocations=a;t.refundAllocationAuto=true;t.processed=false;}}}}
 for(const p of i.transactions.filter(t=>t.amountCents>0&&!t.compensationRole)){const credits=i.transactions.filter(c=>c.refundPurchaseInvoiceId===i.id&&c.refundPurchaseId===p.id),refunded=credits.reduce((s,c)=>s-c.amountCents,0);if(refunded!==p.amountCents)continue;const merged=new Map();for(const t of [p,...credits])for(const a of t.allocations||[])merged.set(a.personId,(merged.get(a.personId)||0)+a.amountCents);if([...merged.values()].every(v=>v===0)){p.refundSettled=true;for(const c of credits)c.refundSettled=true;}}}return state;}
export function refundInfo(state,invoice,t){if(t.amountCents<0&&t.refundPurchaseId){const original=state.invoices.find(i=>i.id===t.refundPurchaseInvoiceId)?.transactions.find(p=>p.id===t.refundPurchaseId);return original?{original,refunded:-t.amountCents,remaining:null}:null;}const credits=state.invoices.flatMap(i=>i.transactions).filter(c=>c.refundPurchaseId===t.id&&c.refundPurchaseInvoiceId===invoice.id);if(!credits.length)return null;const refunded=credits.reduce((s,c)=>s-c.amountCents,0);return{credits,refunded,remaining:t.amountCents-refunded};}
export function linkRefund(current,operation){const state=structuredClone(current),invoice=state.invoices.find(i=>i.id===operation.invoiceId),credit=invoice?.transactions.find(t=>t.id===operation.transactionId),originalInvoice=state.invoices.find(i=>i.id===operation.purchaseInvoiceId),purchase=originalInvoice?.transactions.find(t=>t.id===operation.purchaseId);if(!invoice||invoice.closed||!credit||credit.amountCents>=0||credit.compensationRole||!purchase||purchase.amountCents<=0||purchase.compensationRole)throw Error('Vínculo de estorno indisponível.');const used=state.invoices.flatMap(i=>i.transactions).filter(t=>t.id!==credit.id&&t.refundPurchaseId===purchase.id&&t.refundPurchaseInvoiceId===originalInvoice.id).reduce((s,t)=>s-t.amountCents,0);if(used-credit.amountCents>purchase.amountCents)throw Error('Os estornos excedem o valor da compra.');if(operation.applyPurchaseAllocation){
  const alreadyPaid=(originalInvoice.prepayments||[]).some(p=>!p.voidedAt&&(p.transactionIds||[]).includes(purchase.id));
  if(alreadyPaid)throw Error('Esta compra ja esta vinculada a pagamento antecipado. Confira o pagamento antes de aplicar outro abatimento.');
  const allocations=refundAllocation(purchase,-credit.amountCents);
  if(!allocations)throw Error('Direcione toda a compra original antes de aplicar o estorno a uma pessoa.');
  credit.allocations=allocations;
  credit.manual=true;
  credit.processed=false;
 }
 credit.refundPurchaseId=purchase.id;credit.refundPurchaseInvoiceId=originalInvoice.id;credit.refundLinkMode='manual';return reconcileRefunds(state);}
