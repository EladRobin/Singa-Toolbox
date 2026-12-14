(() => {
  if (window.__singaNotes) return;
  window.__singaNotes = true;

  const COLORS = ['#ffd966', '#ff9f9f', '#9fe3b4', '#9cc9ff', '#d6b3ff'];
  const PREFIX = 'singa-note:';
  const notes = {};
  const els = new Map();
  const timers = new Map();

  const host = document.createElement('div');
  host.id = 'singa-notes-host';
  document.documentElement.append(host);
  const root = host.attachShadow({ mode: 'open' });

  root.innerHTML = \`
  <style>
    :host{all:initial}
    *{box-sizing:border-box;font-family:Heebo,Rubik,"Segoe UI",Arial,sans-serif}
    #fab{position:fixed;left:18px;bottom:18px;width:54px;height:54px;border:0;border-radius:50%;background:#ffd966;color:#1d2733;font-size:25px;cursor:pointer;z-index:2147483646;box-shadow:0 6px 16px #0004}
    #panel{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:min(940px,calc(100vw - 28px));height:min(820px,calc(100vh - 36px));display:flex;flex-direction:column;background:#e6ebf1;color:#1d2733;border-radius:18px;box-shadow:0 18px 55px #0006;z-index:2147483647;direction:rtl;overflow:hidden}
    #panel[hidden]{display:none}
    #shade{position:fixed;inset:0;background:#0b1728a8;z-index:2147483646}
    #shade[hidden]{display:none}
    .top{display:flex;align-items:center;gap:8px;background:#1d2733;color:#f2f5f8;padding:13px 16px}
    .top h2{margin:0;font-size:19px;font-weight:700;margin-inline-end:auto}
    .top button{border:0;border-radius:9px;padding:8px 13px;background:#33445a;color:#f2f5f8;cursor:pointer;font-size:14px}
    .top button.add{background:#ffd966;color:#1d2733;font-weight:700}
    #grid{padding:16px;overflow:auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:14px;align-content:start;flex:1}
    .note{border-radius:5px 5px 13px 5px;padding:11px 11px 8px;min-height:175px;display:flex;flex-direction:column;box-shadow:0 2px 0 #0002,0 8px 14px -8px #0005}
    .note textarea{flex:1;min-height:112px;width:100%;resize:vertical;border:0;outline:0;background:transparent;font-size:16px;line-height:1.5;color:#1d2733;direction:rtl}
    .note.done textarea{text-decoration:line-through;opacity:.5}
    .tools{display:flex;gap:6px;align-items:center}
    .tools button{border:0;border-radius:7px;background:#00000016;color:#1d2733;padding:5px 9px;font-size:13px;cursor:pointer}
    .tools button:hover{background:#00000028}
    .tools .del{margin-inline-start:auto}
    #empty{padding:48px 15px;text-align:center;color:#5d6b7a;font-size:16px}
    #empty[hidden]{display:none}
    #msg{padding:9px 15px 12px;font-size:12px;color:#526174;border-top:1px solid #cbd5df;background:#e6ebf1}
    @media(max-width:520px){#panel{width:calc(100vw - 16px);height:calc(100vh - 18px);border-radius:13px}.top{padding:10px}.top h2{font-size:17px}#grid{padding:10px;grid-template-columns:1fr}.note{min-height:150px}}
  </style>
  <button id="fab" title="פתקים אישיים" aria-label="פתיחת פתקים">📝</button>
  <div id="shade" hidden></div>
  <section id="panel" hidden aria-label="פתקים אישיים">
    <div class="top"><h2>📝 הפתקים שלי</h2><button class="add" id="add">+ פתק חדש</button><button id="close">סגירה</button></div>
    <div id="empty">אין פתקים עדיין. לחצו על "פתק חדש" כדי להתחיל.</div>
    <div id="grid"></div>
    <div id="msg">הפתקים נשמרים ומסתנכרנים דרך פרופיל Chrome שבו התוסף מותקן.</div>
  </section>\`;

  const $ = s => root.querySelector(s);
  const grid = $('#grid'), empty = $('#empty'), panel = $('#panel'), shade = $('#shade'), msg = $('#msg');

  function setMessage(text){ msg.textContent = text; }
  function save(n){
    n.updatedAt = Date.now();
    clearTimeout(timers.get(n.id));
    timers.set(n.id,setTimeout(()=>{
      chrome.storage.sync.set({[PREFIX+n.id]:n},()=>{
        if(chrome.runtime.lastError) setMessage('השמירה נכשלה: '+chrome.runtime.lastError.message);
        else setMessage('נשמר ומסתנכרן דרך פרופיל Chrome זה.');
      });
    },450));
  }

  function build(id){
    const el=document.createElement('article');
    el.className='note';
    el.innerHTML='<textarea placeholder="כתבו כאן..." aria-label="תוכן הפתק"></textarea><div class="tools"><button class="done"></button><button class="color">🎨 צבע</button><button class="del">מחיקה</button></div>';
    const ta=el.querySelector('textarea');
    ta.addEventListener('input',()=>{notes[id].text=ta.value;save(notes[id]);});
    el.querySelector('.done').onclick=()=>{notes[id].done=!notes[id].done;save(notes[id]);render();};
    el.querySelector('.color').onclick=()=>{
      const n=notes[id];n.color=COLORS[(COLORS.indexOf(n.color)+1)%COLORS.length];save(n);render();
    };
    el.querySelector('.del').onclick=()=>{
      if(notes[id].text&&!confirm('למחוק את הפתק הזה?'))return;
      clearTimeout(timers.get(id));timers.delete(id);delete notes[id];
      chrome.storage.sync.remove(PREFIX+id,()=>{if(chrome.runtime.lastError)setMessage('המחיקה לא הסתנכרנה: '+chrome.runtime.lastError.message);});
      render();
    };
    return el;
  }

  function render(){
    const list=Object.values(notes).sort((a,b)=>(b.updatedAt||b.createdAt)-(a.updatedAt||a.createdAt));
    empty.hidden=list.length>0;
    const seen=new Set();
    list.forEach((n,i)=>{
      let el=els.get(n.id);
      if(!el){el=build(n.id);els.set(n.id,el);}
      seen.add(n.id);
      el.style.background=n.color||COLORS[0];
      el.classList.toggle('done',!!n.done);
      el.querySelector('.done').textContent=n.done?'ביטול סימון':'✓ בוצע';
      const ta=el.querySelector('textarea');
      if(root.activeElement!==ta&&ta.value!==(n.text||''))ta.value=n.text||'';
      if(grid.children[i]!==el)grid.insertBefore(el,grid.children[i]||null);
    });
    els.forEach((el,id)=>{if(!seen.has(id)){el.remove();els.delete(id);}});
  }

  function open(){panel.hidden=false;shade.hidden=false;}
  function close(){panel.hidden=true;shade.hidden=true;}
  $('#fab').onclick=()=>panel.hidden?open():close();
  $('#close').onclick=close;
  shade.onclick=close;

  $('#add').onclick=()=>{
    const id=Date.now().toString(36)+Math.random().toString(36).slice(2,7);
    notes[id]={id,text:'',color:COLORS[Object.keys(notes).length%COLORS.length],done:false,createdAt:Date.now(),updatedAt:Date.now()};
    render();save(notes[id]);els.get(id).querySelector('textarea').focus();
  };

  document.addEventListener('click',e=>{
    const link=e.target.closest&&e.target.closest('#notes-link, a[href="#notes"]');
    if(link){e.preventDefault();open();}
  });

  chrome.storage.onChanged.addListener((changes,area)=>{
    if(area!=='sync')return;
    for(const [key,change] of Object.entries(changes)){
      if(!key.startsWith(PREFIX))continue;
      const id=key.slice(PREFIX.length);
      if(change.newValue)notes[id]=change.newValue;else delete notes[id];
    }
    render();
  });

  chrome.storage.sync.get(null,all=>{
    if(chrome.runtime.lastError){setMessage('לא ניתן לטעון פתקים: '+chrome.runtime.lastError.message);return;}
    for(const [key,value] of Object.entries(all||{})){
      if(key.startsWith(PREFIX)&&value&&value.id)notes[value.id]=value;
    }
    render();
  });
})();