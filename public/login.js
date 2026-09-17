const form=document.querySelector('#login-form'),errorNode=document.querySelector('#login-error'),toggle=document.querySelector('#toggle-password'),password=form.elements.password;

const reason=new URLSearchParams(location.search).get('reason');
if(reason==='expired'){errorNode.classList.add('notice');errorNode.textContent='登录会话已超时，请重新登录。';}
else if(reason==='logout'){errorNode.classList.add('notice');errorNode.textContent='你已安全退出团队工作区。';}

toggle.addEventListener('click',()=>{
  const visible=password.type==='text';password.type=visible?'password':'text';toggle.textContent=visible?'显示':'隐藏';toggle.setAttribute('aria-label',visible?'显示密码':'隐藏密码');
});

form.addEventListener('submit',async event=>{
  event.preventDefault();const submit=form.querySelector('[type="submit"]');submit.disabled=true;errorNode.classList.remove('notice');errorNode.textContent='';const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
  try{
    const response=await fetch('/api/auth/login',{method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({username:form.elements.username.value,password:password.value})});
    let result={};try{result=await response.json();}catch{/* The generic message below covers malformed responses. */}
    if(!response.ok)throw new Error(result.error || '登录失败，请稍后重试');
    const requested=new URLSearchParams(location.search).get('next') || '/',next=requested.startsWith('/') && !requested.startsWith('//')?requested:'/';location.replace(next);
  }catch(error){errorNode.textContent=error.name==='AbortError'?'登录等待超过 15 秒，请检查网络后重试。':error.message || '无法连接服务器，请稍后重试';password.select();}
  finally{clearTimeout(timer);submit.disabled=false;}
});
