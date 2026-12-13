import {createHmac, randomInt} from 'node:crypto';

export function createEmailVerification({store,mail,secret,now=Date.now,makeCode=()=>
  String(randomInt(0,1_000_000)).padStart(6,'0')}) {
  if(typeof secret!=='string'||Buffer.byteLength(secret)<32)
    throw new Error('Email verification requires a secret of at least 32 bytes.');
  if(typeof mail?.send!=='function')throw new Error('Email delivery adapter is required.');
  const digest=(id,address,code)=>createHmac('sha256',secret)
    .update(id+'\0'+address+'\0'+code).digest('hex');

  return {
    async send(id,address) {
      const row=store.get(id);
      if(!row||row.applicant_email!==address)return 'unavailable';
      const code=makeCode();
      const issued=store.issueEmailVerification(id,address,digest(id,address,code),now());
      if(issued!=='issued')return issued;
      try {
        const sent=await mail.send({
          to:address,
          subject:'WhiteTree Realms — verify your email',
          text:'Your WhiteTree Realms verification code is '+code+
            '. It expires in 10 minutes. If you did not request access, ignore this message.',
        })===true;
        return sent?'sent':'delivery_failed';
      } catch {return 'delivery_failed';}
    },
    verify(id,code) {
      const row=store.get(id);
      if(!row||!row.applicant_email)return 'unavailable';
      const supplied=typeof code==='string'&&code.length<=32?code:'';
      return store.verifyEmailVerification(id,digest(id,row.applicant_email,supplied),now());
    },
  };
}
