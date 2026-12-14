import {effective,shares,normalize,refundSuggestion} from './ledger.mjs';
import {personStatement,statementText} from './person-summary.mjs';
export function personBankPrepayments(invoice,personId){
 const result=[];
 for(const p of invoice.prepayments||[]){
  if(p.voidedAt)continue;
  const purchases=(p.transactionIds||[]).map(id=>invoice.transactions.find(t=>t.id===id));
  if(!purchases.length||purchases.some(t=>!t||t.amountCents<=0||t.compensationRole))continue;
  if(purchases.reduce((sum,t)=>sum+t.amountCents,0)!==p.amountCents)continue;
  if(purchases.some(t=>(t.allocations||[]).reduce((sum,a)=>sum+a.amountCents,0)!==t.amountCents))continue;
  const amountCents=purchases.reduce((sum,t)=>sum+(t.allocations||[]).filter(a=>a.personId===personId).reduce((s,a)=>s+a.amountCents,0),0);
  if(amountCents>0)result.push({id:p.id,amountCents,date:p.date});
 }
 return result;
}
export function paymentBalance(invoice,personId){const total=personStatement(invoice,personId).total,paid=(invoice.payments||[]).filter(p=>p.personId===personId&&!p.voidedAt).reduce((s,p)=>s+p.amountCents,0),bankPaid=personBankPrepayments(invoice,personId).reduce((s,p)=>s+p.amountCents,0),balance=total-paid-bankPaid;return{total,paid,bankPaid,balance,due:Math.max(0,balance),credit:Math.max(0,-balance)}}
export function reviewAlerts(invoice,state){const result=[],groups=new Map();const balancedCents=(invoice.transactions||[]).filter(t=>!t.compensationRole&&normalize(t.name)==='saldo restante da fatura anterior'&&Math.abs(t.amountCents)===1);const skipBalance=balancedCents.length===2&&balancedCents[0].amountCents+balancedCents[1].amountCents===0?new Set(balancedCents.map(t=>t.id)):new Set();for(const t of invoice.transactions.filter(t=>!t.compensationRole&&effective(t)!==0&&!skipBalance.has(t.id))){const key=[t.date,normalize(t.name),t.amountCents,t.cardId||t.sourceLast4||'',t.installment||1,t.totalInstallments||1].join('|');if(!groups.has(key))groups.set(key,[]);groups.get(key).push(t);if(t.amountCents<0&&!t.refundOriginConfirmed&&!t.refundPurchaseId){const suggestion=refundSuggestion(t,invoice,state);result.push({id:'refund:'+t.id+':'+key,kind:'refund',title:'Origem do estorno para revisar',description:suggestion?'Sugestão: cartão '+suggestion.card.last4+' · '+(suggestion.person?.name||suggestion.card.name)+'. Confirme antes de usar como referência.':'Não há origem confirmada para este crédito.',rows:[t]})}}for(const [key,rows] of groups)if(rows.length>1)result.unshift({id:'duplicate:'+key+':'+rows.map(t=>t.id).sort().join(','),kind:'duplicate',title:'Possível repetição na fatura',description:'Mesmo dia, descrição, valor e cartão. Pode ser uma compra legítima repetida: confira o PDF.',rows});return result.map(a=>({...a,reviewed:(invoice.alertReviews||[]).some(r=>r.alertId===a.id)}))}
export function installmentForecast(invoice){const months=new Map();for(const t of invoice.transactions){if(t.compensationRole||t.amountCents<=0||!Number.isInteger(t.installment)||!Number.isInteger(t.totalInstallments)||t.installment<1||t.totalInstallments<=t.installment||t.totalInstallments>120)continue;for(let n=t.installment+1;n<=t.totalInstallments;n++){const date=new Date(invoice.month+'-15T12:00:00Z');date.setUTCMonth(date.getUTCMonth()+n-t.installment);const month=date.toISOString().slice(0,7);if(!months.has(month))months.set(month,[]);months.get(month).push({transactionId:t.id,name:t.name,cardId:t.cardId,installment:n,totalInstallments:t.totalInstallments,amountCents:t.amountCents,allocations:shares(t)})}}return [...months].sort(([a],[b])=>a.localeCompare(b)).map(([month,rows])=>({month,rows,total:rows.reduce((s,t)=>s+t.amountCents,0)}))}
export function closingSnapshot(invoice,state,at){return{id:invoice.id+':'+at,at,month:invoice.month,officialCents:invoice.officialCents,people:state.people.map(person=>({personId:person.id,name:person.name,...personStatement(invoice,person.id),text:statementText({...invoice,closed:true},person,state.cards)}))}}
export const editFields=t=>({allocations:t.allocations||[],cardId:t.cardId||'',processed:!!t.processed,manual:!!t.manual});
// Prepayments are evidence of settled purchases, not new bank credits or transfers between people.
// The invoice PDF already contains bank credits; never alter its transaction totals.
export function prepaymentReconciliation(invoice,entry){
 const settled=(entry.transactionIds||[]).map(id=>invoice.transactions.find(t=>t.id===id));
 const purchasesCents=settled.reduce((sum,t)=>sum+(t?.amountCents||0),0);
 const bankCents=Number.isSafeInteger(entry.bankCents)?entry.bankCents:null;
 return {purchasesCents,bankCents,differenceCents:bankCents===null?null:bankCents-entry.amountCents};
}
export function unlinkedBankPayments(invoice){
 const used=new Set((invoice.prepayments||[]).filter(p=>!p.voidedAt&&p.bankPaymentId).map(p=>p.bankPaymentId));
 return (invoice.bankPayments||[]).filter(p=>!used.has(p.id));
}
function validatePrepayment(invoice,entry){
 if(entry?.bankPaymentId){
  const source=(invoice.bankPayments||[]).find(b=>b.id===entry.bankPaymentId);
  if(!source||source.amountCents!==entry.amountCents||source.date!==entry.date)throw Error('Pagamento do PDF não confere com o registro. Selecione o lançamento bancário correto.');
 }
 if(!entry||typeof entry.id!=='string'||!entry.id||!Number.isSafeInteger(entry.amountCents)||entry.amountCents<=0||
 !Array.isArray(entry.transactionIds)||entry.transactionIds.length<1||entry.transactionIds.length>1000||
 entry.transactionIds.some(id=>typeof id!=='string')||new Set(entry.transactionIds).size!==entry.transactionIds.length||
 typeof entry.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(entry.date)||
 !Number.isFinite(Date.parse(entry.date+'T12:00:00Z'))||new Date(entry.date+'T12:00:00Z').toISOString().slice(0,10)!==entry.date||
 (entry.bankCents!==null&&entry.bankCents!==undefined&&(!Number.isSafeInteger(entry.bankCents)||entry.bankCents<0))||
 (entry.note!==undefined&&(typeof entry.note!=='string'||entry.note.length>500)))throw Error('Dados da antecipação inválidos.');
 const ids=new Set(invoice.transactions.filter(t=>t.amountCents>0&&!t.compensationRole&&!t.refundSettled).map(t=>t.id));
 if(entry.transactionIds.some(id=>!ids.has(id)))throw Error('Selecione compras válidas desta fatura.');
 const total=entry.transactionIds.reduce((sum,id)=>sum+invoice.transactions.find(t=>t.id===id).amountCents,0);
 if(total!==entry.amountCents)throw Error('O pagamento deve corresponder exatamente ao total das compras selecionadas.');
}
export function applyFinanceOperation(state,op){const invoice=state.invoices.find(i=>i.id===op.invoiceId);if(!invoice)throw Error('Fatura não encontrada.');if(op.type==='payment'){const p=op.payment;if(!p||!p.id||!state.people.some(person=>person.id===p.personId)||!Number.isSafeInteger(p.amountCents)||p.amountCents<=0||!/^\d{4}-\d{2}-\d{2}$/.test(p.date)||new Date(p.date+'T12:00:00Z').toISOString().slice(0,10)!==p.date)throw Error('Informe pessoa, valor positivo e uma data válida.');if((invoice.payments||[]).some(existing=>existing.id===p.id))throw Error('Pagamento já registrado.');invoice.payments=[...(invoice.payments||[]),{id:p.id,personId:p.personId,amountCents:p.amountCents,date:p.date,method:String(p.method||'Pix'),note:String(p.note||'').slice(0,500)}];}
 else if(op.type==='record-prepayment'){if(invoice.closed)throw Error('Reabra a fatura antes de vincular antecipações.');const entry=op.prepayment;validatePrepayment(invoice,entry);if((invoice.prepayments||[]).some(p=>p.id===entry.id))throw Error('Antecipação já registrada.');const used=new Set((invoice.prepayments||[]).filter(p=>!p.voidedAt).flatMap(p=>p.transactionIds));if(entry.transactionIds.some(id=>used.has(id)))throw Error('Uma das compras já está vinculada a outra antecipação.');if(entry.bankPaymentId&&(invoice.prepayments||[]).some(p=>!p.voidedAt&&p.bankPaymentId===entry.bankPaymentId))throw Error('Este pagamento bancário já foi identificado e vinculado.');if(entry.transactionIds.some(id=>invoice.transactions.some(t=>t.refundPurchaseId===id&&t.refundPurchaseInvoiceId===invoice.id)))throw Error('Uma dessas compras ja possui estorno vinculado. Confira antes de abater novamente.');invoice.prepayments=[...(invoice.prepayments||[]),{id:entry.id,transactionIds:[...entry.transactionIds],amountCents:entry.amountCents,bankCents:entry.bankCents??null,bankPaymentId:entry.bankPaymentId||null,date:entry.date,note:String(entry.note||'').slice(0,500)}];}
 else if(op.type==='void-prepayment'){if(invoice.closed)throw Error('Reabra a fatura antes de cancelar antecipações.');const entry=(invoice.prepayments||[]).find(p=>p.id===op.prepaymentId);if(!entry||entry.voidedAt)throw Error('Antecipação não encontrada.');entry.voidedAt=op.at;}
 else if(op.type==='void-payment'){const payment=(invoice.payments||[]).find(p=>p.id===op.paymentId);if(!payment||payment.voidedAt)throw Error('Pagamento indisponível.');payment.voidedAt=op.at;}
 else if(op.type==='review-alert'){const alert=reviewAlerts(invoice,state).find(a=>a.id===op.alertId);if(!alert)throw Error('Este alerta mudou. Atualize a página.');invoice.alertReviews=[...(invoice.alertReviews||[]).filter(r=>r.alertId!==op.alertId),{alertId:op.alertId,at:op.at}];}
 else if(op.type==='undo-edit'){if(invoice.closed)throw Error('Reabra a fatura antes de desfazer.');const edit=(invoice.undoLog||[]).find(e=>e.id===op.editId);if(!edit||edit.undoneAt)throw Error('Alteração já desfeita ou indisponível.');if(edit.transactionId==='__carry'){if(JSON.stringify(invoice.carryAllocations||[])!==JSON.stringify(edit.after))throw Error('O saldo mudou depois dessa edição. Revise antes de desfazer.');invoice.carryAllocations=edit.before;}else{const t=invoice.transactions.find(t=>t.id===edit.transactionId);if(!t||JSON.stringify(editFields(t))!==JSON.stringify(edit.after))throw Error('Esta compra mudou depois dessa edição. Revise antes de desfazer.');Object.assign(t,edit.before)}edit.undoneAt=op.at;}
 else throw Error('Operação financeira inválida.');return state;}
export function validatePayments(invoice,people){const used=new Set();const entryIds=new Set();for(const entry of invoice.prepayments||[]){validatePrepayment(invoice,entry);if(entryIds.has(entry.id))throw Error('Antecipação duplicada.');entryIds.add(entry.id);if(!entry.voidedAt){for(const id of entry.transactionIds){if(used.has(id))throw Error('Compra vinculada duas vezes a antecipações.');used.add(id)}}}
const bankIds=new Set();for(const bank of invoice.bankPayments||[]){if(!bank.id||bankIds.has(bank.id)||!Number.isSafeInteger(bank.amountCents)||bank.amountCents<=0||typeof bank.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(bank.date)||!Number.isFinite(Date.parse(bank.date+'T12:00:00Z')))throw Error('Pagamento importado inválido.');bankIds.add(bank.id)}const ids=new Set();for(const p of invoice.payments||[]){if(!p.id||ids.has(p.id)||!people.has(p.personId)||!Number.isSafeInteger(p.amountCents)||p.amountCents<=0||!/^\d{4}-\d{2}-\d{2}$/.test(p.date)||!Number.isFinite(Date.parse(p.date+'T12:00:00Z'))||new Date(p.date+'T12:00:00Z').toISOString().slice(0,10)!==p.date)throw Error('Pagamento inválido.');ids.add(p.id)}}
