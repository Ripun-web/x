'use strict';
window.RBAPI = (() => {
  let csrf = '';
  async function request(path, options={}) {
    const method=(options.method||'GET').toUpperCase();
    const headers={...(options.headers||{})};
    if(options.body && typeof options.body!=='string'){headers['Content-Type']='application/json';options.body=JSON.stringify(options.body);}
    if(csrf && !['GET','HEAD','OPTIONS'].includes(method)) headers['X-CSRF-Token']=csrf;
    const started=performance.now();
    const response=await fetch(path,{...options,method,headers,credentials:'same-origin'});
    const type=response.headers.get('content-type')||'';
    const data=type.includes('application/json')?await response.json():await response.text();
    if(!response.ok){const error=new Error(data?.error||('HTTP '+response.status));error.status=response.status;error.data=data;throw error;}
    return {data,status:response.status,duration:Math.round(performance.now()-started)};
  }
  async function login(pin){const r=await request('/api/login',{method:'POST',body:{pin}});csrf=r.data.csrf;return r.data;}
  async function restore(){try{const r=await request('/api/session');csrf=r.data.csrf;return true;}catch{return false;}}
  async function logout(){try{await request('/api/logout',{method:'POST'});}finally{csrf='';}}
  return {request,login,restore,logout,get csrf(){return csrf;}};
})();