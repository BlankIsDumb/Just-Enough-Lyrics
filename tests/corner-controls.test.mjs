import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import * as sass from 'sass';
import {transformSync} from 'esbuild';
import {buildCornerFixture} from './corner-controls-fixture.mjs';
import {runFocusedFixture} from './chromium-focus-harness.mjs';
import {chrome} from './chrome-path.mjs';

test('shared quick-setting writes preserve modal storage, other scopes, and rounded step bounds', async () => {
  const code = await buildCornerFixture(false);
  const data = new Map(), previous = globalThis.localStorage;
  globalThis.localStorage = {getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)};
  try {
    const m = new Function(code + ';return cornerModule')();
    const {StepControlValue:step,TimingOffsetInput:timing,PrimarySizeInput:size,PresentationSettings:p,TimingSettings:t}=m;
    m.SaveTimingOffset('Shared',.5);m.SaveTimingOffset('NowPlaying',-.25);m.SaveTimingOffset('FullLyrics',.3);
    assert.deepEqual(JSON.parse(data.get('JustEnoughLyrics/Timing')).offsets,{Shared:.5,NowPlaying:-.25,FullLyrics:.3});
    m.SaveLayoutField('FullLyrics','primaryRatio',1.35);m.SaveLayoutField('FullLyrics','follow',false);
    m.SaveBackgroundField('FullLyrics','mode','static');
    const saved=JSON.parse(data.get('JustEnoughLyrics/Presentation'));
    assert.equal(saved.profiles.FullLyrics.layout.primaryRatio,1.35);
    assert.equal(saved.profiles.FullLyrics.layout.follow,false);
    assert.equal(saved.profiles.FullLyrics.background.mode,'static');
    const reopened=m.CreatePresentationSettings(globalThis.localStorage);
    assert.deepEqual(reopened.getLayout('FullLyrics'),p.getLayout('FullLyrics'));
    assert.equal(m.CreateTimingSettings(globalThis.localStorage).get('FullLyrics'),t.get('FullLyrics'));
    assert.equal(saved.profiles.NowPlaying.layout.primaryRatio,1);
    for(const bounds of [timing,size]) {
      assert.equal(step(bounds.max,1,bounds),bounds.max);assert.equal(step(bounds.min,-1,bounds),bounds.min);
      assert.equal(step(bounds.max-.01,1,bounds),bounds.max);assert.equal(step(bounds.min+.01,-1,bounds),bounds.min);
    }
    assert.equal(String(step(.25,1,timing)),'0.3');assert.equal(String(step(.35,-1,timing)),'0.3');
    let value=0;for(let i=0;i<6;i++)value=step(value,1,timing);assert.equal(String(value),'0.3');
    // Exact legacy shortcut semantics, including a remembered language while
    // the master is Off. Master-only writes would fail these assertions.
    p.setRomanized('FullLyrics','Japanese',true);
    p.setRomanized('FullLyrics','Chinese',true);
    p.setRomanized('FullLyrics','Japanese',false);
    assert.equal(p.getConversions('FullLyrics').enabled,true);
    assert.equal(p.getConversions('FullLyrics').languages.Japanese.enabled,false);
    assert.equal(p.isRomanized('FullLyrics','Chinese'),true);
  } finally {globalThis.localStorage=previous;}
});

const pageSources=Object.fromEntries(['Fullscreen','Contained'].map(surface=>[surface,readFileSync('Extension/Source/LyricViews/Page/'+surface+'.ts','utf8')]));
const template=(surface,name)=>pageSources[surface].match(new RegExp('const '+name+' = `([\\s\\S]*?)`'))?.[1].replace(/\$\{[^}]*\}/g,'')||'';
const templates={Fullscreen:template('Fullscreen','Container'),Contained:template('Contained','Container')};
test('both page surfaces mount corners in the lyric area and remove obsolete page controls/assets',()=>{
  for(const surface of ['Fullscreen','Contained']) {
    const source=pageSources[surface];
    assert.match(source,/SetupProviderControls\(content, this\.Maid\)/);
    assert.doesNotMatch(source,/Romanize|SetupRomanizationButton|SetupProviderControls\((?:header|viewControls),/);
  }
  assert.doesNotMatch(readFileSync('Extension/Source/ProviderControls.ts','utf8'),/Additional Options|BL-ProviderMenu|BL-OptionsButton/);
  assert.doesNotMatch(readFileSync('Extension/Source/Stylings/ProviderControls.scss','utf8'),/BL-ProviderMenu|BL-ProviderOpen/);
  assert.doesNotMatch(readFileSync('Extension/Source/LyricViews/Page/Shared.ts','utf8'),/SetupRomanizationButton/);
  assert.doesNotMatch(readFileSync('Extension/Source/LyricViews/Page/Icons.ts','utf8'),/EnableRomanization|DisableRomanization/);
  assert.doesNotMatch(readFileSync('Extension/Source/LyricViews/Page/style.scss','utf8'),/#Romanize/);
  assert.doesNotMatch(pageSources.Contained,/ViewControls|#Cinema|#Close|const Header|HeaderQuery|Enter Cinema/);
  assert.doesNotMatch(templates.Contained,/id="(?:Cinema|Close)"/);
  assert.doesNotMatch(readFileSync('Extension/Source/LyricViews/Page/style.scss','utf8'),/:has\(\.BeautifulLyricsPage\.Contained\)|#Cinema/);
});

test('corner menu rules leave border radii themeable',()=>{
  const css=sass.compile('Extension/Source/Stylings/ProviderControls.scss').css;
  const rules=[...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(rule=>rule[1].includes('.BL-CornerMenu'));
  assert.ok(rules.length>0,'compiled menu rules exist');
  for(const rule of rules)assert.doesNotMatch(rule[2],/border-(?:radius|(?:top|bottom)-(?:left|right)-radius)\s*:[^;}]*!important/i,rule[1]);
});

test('Contained keeps public close, no-song handling and cleanup without the hover row',()=>{
  const {code}=transformSync(pageSources.Contained,{loader:'ts',format:'cjs',target:'chrome120'});
  for(const previous of ['/collection',undefined]) {
    const pushes=[],closed=[],content={},calls=[];let onSong,pending,removed=false,backgroundDestroyed=false;
    // Execute the actual controller with small host substitutes. The public
    // Close path is still used by the playbar after the visible row is removed.
    const player={Song:{},SongChanged:{Connect(callback){onSong=callback;return {Disconnect(){onSong=undefined}}}}};
    const history={entries:previous?[{pathname:previous},{pathname:'/BeautifulLyrics/Page'}]:[],push:value=>pushes.push(value)};
    const container={querySelector(selector){assert.equal(selector,'.Content');return content},remove(){removed=true}};
    const page={style:{},appendChild(node){assert.equal(node,container)}};
    class Maid {
      items=[];Destroyed={Connect:callback=>closed.push(callback)};
      Give(item){this.items.push(item);return item}
      Destroy(){for(const item of this.items.splice(0)){if(typeof item==='function')item();else if(item.Destroy)item.Destroy();else if(item.Disconnect)item.Disconnect();else item.remove()}for(const callback of closed)callback()}
    }
    const dependencies={
      '../../ProviderControls.ts':{SetupProviderControls:area=>calls.push(['controls',area])},
      './style.scss':{},'@Universal/Modules/Maid.ts':{Maid},
      '@Universal/Modules/Scheduler.ts':{Timeout(delay,callback){assert.equal(delay,1);pending=callback;return {Destroy(){pending=undefined}}}},
      '@Spices/Spicetify/Services/Session.ts':{SpotifyHistory:history},
      '@Spices/Spicetify/Services/Player/mod.ts':player,
      './Shared.ts':{CreateLyricsRenderer:area=>calls.push(['renderer',area])},
      '../Shared.ts':{CreateElement(html){assert.doesNotMatch(html,/ViewControls|id="(?:Cinema|Close)"/);return container}},
      '../../Modules/Background/BackgroundController.ts':class {Destroy(){backgroundDestroyed=true}},
    };
    const module={exports:{}};
    new Function('require','module','exports',code)(name=>{assert.ok(name in dependencies,name);return dependencies[name]},module,module.exports);
    const view=new module.exports.default(page,true);let didClose=0;view.Closed.Connect(()=>didClose++);
    assert.deepEqual(calls,[['renderer',content],['controls',content]]);
    assert.equal(page.style.containerType,'inline-size');
    pending();assert.deepEqual(pushes,[]);
    view.Close();assert.equal(pushes.pop(),previous??'/');
    player.Song=undefined;onSong();assert.equal(pushes.pop(),previous??'/');
    pending();assert.equal(pushes.pop(),previous??'/');
    view.Destroy();assert.equal(page.style.containerType,'');
    assert.ok(removed&&backgroundDestroyed);assert.equal(onSong,undefined);assert.equal(pending,undefined);assert.equal(didClose,1);
  }
});

test('corner controls: native layout, menus, modal parity, keyboard, fullscreen and teardown', {skip:!chrome}, async()=>{
  const code=await buildCornerFixture();
  // Theme button radii remain intentional, including on provider and All
  // settings rows. The inset layout must allow this higher-specificity rule.
  const css=['Extension/Source/Stylings/ProviderControls.scss','Extension/Source/LyricViews/Page/style.scss'].map(file=>sass.compile(file).css).join('\n')+
    '\n:root button:not([data-theme-exempt]):not([data-theme-plain]) { border-radius: 8px !important; }';
  const directory=await mkdtemp(path.join(tmpdir(),'jel-corners-'));
  try {
    for(const future of [false,true]) {
      const script=`window.addEventListener('load',async()=>{
        document.body.style.background='#000';
        const check=(ok,message)=>{if(!ok)throw Error(message)};
        const near=(a,b,message)=>check(Math.abs(a-b)<1,message+' '+a+' / '+b);
        const frame=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const data=new Map(),future=${future};let failStorage=false;
        if(future){data.set('JustEnoughLyrics/Timing',JSON.stringify({version:999}));data.set('JustEnoughLyrics/Presentation',JSON.stringify({version:999}));data.set('JustEnoughLyrics/SongOffsets',JSON.stringify({version:999}));}
        const storage={getItem:key=>data.get(key)??null,setItem:(key,value)=>{if(failStorage)throw Error('quota');data.set(key,value)},removeItem:key=>data.delete(key)};
        Object.defineProperty(globalThis,'localStorage',{value:storage,configurable:true});
        class Maid{items=[];Give(item){this.items.push(item);return item}Destroy(){for(const item of this.items.splice(0)){if(typeof item==='function')item();else if(item.Disconnect)item.Disconnect();else item.remove()}}}
        globalThis.fixtureGlobalMaid=new Maid();
        const tooltips=[];let form;
        const modal=document.createElement('div');modal.className='spicetify-popup-container';
        globalThis.fixtureSpotify={TippyProps:{},PopupModal:{display({content}){modal.replaceChildren(content);document.body.append(modal);form=content},hide(){modal.remove()}},Tippy(button,props){
          const popup={content:props.content,destroyed:false,setContent(value){this.content=value},hide(){this.popper?.remove()},destroy(){this.destroyed=true;this.hide()}};
          if(props.render)popup.popper=props.render().popper;tooltips.push(popup);return popup;
        }};
        ${code}
        const m=cornerModule,p=m.PresentationSettings,t=m.TimingSettings;
        const lyric=(name,type,word=false,language='Japanese')=>({Type:type,Source:{Provider:name,HasWordSync:word},RomanizedLanguage:language});
        const choices=[lyric('Musixmatch','Syllable',true),lyric('Spotify','Static'),lyric('LRCLIB','Line'),lyric('AMLL','Syllable',true)];
        const templates=${JSON.stringify(templates)};
        const mounted=[];
        const visible=element=>{for(let node=element;node instanceof HTMLElement;node=node.parentElement){const s=getComputedStyle(node);if(s.display==='none'||s.visibility==='hidden'||Number(s.opacity)===0)return false}return element.getClientRects().length>0};
        function mount(surface){
          // Keep the first anchor inside the headless viewport so normal
          // above-button placement is tested separately from viewport clamping.
          const host=document.createElement('div');host.className='Root__main-view';host.style.cssText='width:760px;height:min(360px, calc(100vh - 32px));position:relative;container-type:size';document.body.append(host);
          host.innerHTML=templates[surface];const area=host.querySelector('.Content');area.style.background='#000';
          const maid=new Maid();m.SetupProviderControls(area,maid);
          const root=area.querySelector('.BL-CornerControls'),buttons=[...root.querySelectorAll(':scope > button')],panels=[...root.querySelectorAll(':scope > .BL-CornerMenu')];
          const result={host,area,maid,root,buttons,panels};mounted.push(result);return result;
        }
        const button=(panel,text)=>[...panel.querySelectorAll('button')].find(el=>el.textContent===text);
        const control=(panel,label)=>panel.querySelector('[aria-label="'+label+'"]');
        const click=el=>el.click();const change=el=>el.dispatchEvent(new Event('change',{bubbles:true}));
        const shown=()=>[...document.querySelectorAll('.BL-CornerMenu:popover-open')];
        const textLeft=element=>{const range=document.createRange();range.selectNodeContents(element);return range.getBoundingClientRect().left};
        const insetRows=panel=>{
          const bounds=panel.getBoundingClientRect(),style=getComputedStyle(panel),titleLeft=textLeft(panel.querySelector('h3'));
          const borderLeft=parseFloat(style.borderLeftWidth),borderRight=parseFloat(style.borderRightWidth);
          near(bounds.width,240,'menu width stays fixed');
          for(const side of ['Top','Right','Bottom','Left'])near(parseFloat(style['padding'+side]),4,'menu inner padding');
          near(titleLeft-bounds.left-borderLeft,12,'title text keeps 12px inset');
          const rows=panel.querySelectorAll('.BL-QuickRow,button.BL-ProviderChoice,button.BL-AllSettings,button.BL-ClearSong');
          check(rows.length>0,'menu has full-width rows');
          for(const row of rows){
            const rowBounds=row.getBoundingClientRect(),rowStyle=getComputedStyle(row);
            near(rowBounds.height,40,'row height stays fixed');
            near(rowBounds.left-bounds.left-borderLeft,4,'row sits inside left padding');
            near(bounds.right-borderRight-rowBounds.right,4,'row sits inside right padding');
            near(parseFloat(rowStyle.paddingLeft),8,'row left padding');near(parseFloat(rowStyle.paddingRight),8,'row right padding');
            if(row.matches('.BL-QuickRow')){
              near(row.firstElementChild.getBoundingClientRect().left,titleLeft,'title and row labels align');
              near(bounds.right-borderRight-row.lastElementChild.getBoundingClientRect().right,12,'controls keep 12px inset');
            }else if(row.matches('.BL-AllSettings,.BL-ClearSong'))near(textLeft(row),titleLeft,'All settings and clear text align with title');
            if(row.matches('button'))check(rowStyle.borderRadius==='8px','theme can round menu buttons');
          }
        };
        try {
          m.SetSong(lyric('Musixmatch','Line',false),choices);
          const first=mount('Fullscreen'),second=mount('Contained');await frame();
          check(!second.host.querySelector('.ViewControls,#Cinema,#Close'),'Contained has no hover controls row or its buttons');
          check(first.host.querySelector('.ViewControls #Close')&&first.host.querySelector('.ViewControls #Fullscreen'),'Fullscreen cover-art controls remain');
          for(const view of mounted){
            check(view.buttons.length===3&&view.panels.length===3&&view.buttons.every(el=>el.type==='button'&&visible(el)),'three visible native buttons without hover in '+view.host.querySelector('.BeautifulLyricsPage').className);
            check(!view.host.querySelector('#Romanize,.BL-OptionsButton'),'old buttons gone');
            check(!view.root.closest('.ViewControls,.PlayPanel'),'corners outside hover/inactivity subtree');
            for(const old of view.host.querySelectorAll('.ViewControls')){old.style.opacity='0';old.style.display='none'}
            check(view.buttons.every(visible),'corners survive hidden legacy controls');
            check(getComputedStyle(document.body).backgroundColor==='rgb(0, 0, 0)','corner contrast fixture uses a black page');
            const box=view.area.getBoundingClientRect(),bounds=view.root.getBoundingClientRect();near(box.right-bounds.right,16,'right inset');near(box.bottom-bounds.bottom,16,'bottom inset');
            near(view.buttons[0].getBoundingClientRect().width,40,'button width');near(view.buttons[0].getBoundingClientRect().height,40,'button height');
            for(const button of view.buttons){
              near(button.getBoundingClientRect().width,40,'each corner button remains 40px wide');near(button.getBoundingClientRect().height,40,'each corner button remains 40px tall');
              check(getComputedStyle(button).boxShadow!=='none','corner button inset outline is visible on black');
            }
            check(getComputedStyle(view.root.querySelector('.BL-CornerCredit')).boxShadow!=='none','corner credit inset outline is visible on black');
            check(getComputedStyle(view.root).pointerEvents==='none'&&getComputedStyle(view.buttons[0]).pointerEvents==='auto','pointer-event isolation');
          }
          const [providerButton,quickButton,songButton]=first.buttons,[provider,quick,song]=first.panels;
          for(const id of ['Musixmatch','AMLL','LRCLIB','Spotify']) {
            m.SetSong(lyric(id,'Line'));check(first.root.firstElementChild.textContent===id,'plain provider credit '+id);
            near(first.root.firstElementChild.getBoundingClientRect().bottom,providerButton.getBoundingClientRect().bottom,'one-line credit bottom aligns with provider button');
          }
          for(const [source,text] of [['apple_music','Apple Music'],['spotify','Spotify'],['unknown','Unknown source']]) {
            m.SetSong({...lyric('Spicy','Line'),Attribution:{Source:source,People:[]}});
            check(first.root.firstElementChild.textContent===text+' \\u00b7 Spicy Lyrics','Spicy source before provider');
          }
          const spicy={...lyric('Spicy','Line'),Attribution:{Source:'spicy_lyrics',People:[{Name:'Sppq',Role:'Uploader',URL:'https://spicylyrics.org/user/sppq'},{Name:'ShoQB',Role:'Maker'}]}};
          m.SetSong(spicy,choices,m.SongLyricsLoaded);
          check(first.root.firstElementChild.textContent==='Spicy Lyrics \\u00b7 Sppq \\u00b7 ShoQB','Spicy people after provider');
          const creditLink=first.root.firstElementChild.querySelector('a');
          check(creditLink.target==='_blank'&&creditLink.rel==='noopener noreferrer'&&creditLink.title==='Uploader: Sppq','corner safe links and role title');
          check(first.root.firstElementChild.querySelector('span.BL-CreditPerson').title==='Maker: ShoQB','unlinked person title');
          m.SetSong({...spicy,Attribution:{Source:'spicy_lyrics',People:[{Name:'Long contributor '.repeat(30),Role:'Uploader'}]}});await frame();
          for(const view of mounted) {
            const credit=view.root.firstElementChild,box=view.area.getBoundingClientRect();
            check(credit.getBoundingClientRect().height>40&&getComputedStyle(credit).textOverflow!=='ellipsis','corner wraps without truncation');
            near(box.right-view.buttons[2].getBoundingClientRect().right,16,'long credit keeps rightmost button right inset');
            for(const button of view.buttons)near(box.bottom-button.getBoundingClientRect().bottom,16,'long credit keeps button bottom inset');
          }
          m.SetSong(lyric('Musixmatch','Line',false),choices);await frame();
          check(first.area.getBoundingClientRect().top>=0&&first.area.getBoundingClientRect().bottom<=document.documentElement.clientHeight,'first lyric area fits fixture viewport');
          click(providerButton);check(shown().length===1&&provider.matches(':popover-open'),'provider opens');
          insetRows(provider);
          check(first.root.children.length===7&&[...first.root.children].every((el,index)=>el===[first.root.querySelector('.BL-CornerCredit'),providerButton,provider,quickButton,quick,songButton,song][index]),'credit first, panels follow their triggers in DOM tab order');
          near(provider.getBoundingClientRect().right,first.root.getBoundingClientRect().right,'menu right-aligns to button row');
          near(provider.getBoundingClientRect().bottom,providerButton.getBoundingClientRect().top-8,'menu opens directly above button');
          // Reproduce an anchor just beyond the viewport bottom independently;
          // its menu must stay visible rather than following it offscreen.
          click(providerButton);
          const fittedHeight=first.host.style.height;
          first.host.style.height=(document.documentElement.clientHeight+80)+'px';await frame();
          check(providerButton.getBoundingClientRect().top>document.documentElement.clientHeight,'clamp case places button beyond viewport bottom');
          click(providerButton);
          const clamped=provider.getBoundingClientRect();
          check(clamped.left>=0&&clamped.top>=0&&clamped.right<=document.documentElement.clientWidth&&clamped.bottom<=document.documentElement.clientHeight,'bottom-edge menu stays fully inside viewport');
          near(clamped.bottom,document.documentElement.clientHeight-8,'bottom-edge menu clamps to viewport inset');
          click(providerButton);first.host.style.height=fittedHeight;await frame();click(providerButton);
          check(providerButton.getAttribute('aria-expanded')==='true','expanded state');
          check([...provider.querySelectorAll('.BL-SyncTag')].map(el=>el.textContent).join(',')==='Line,Plain,Line,Word','tags use effective selected lyrics');
          click(provider.querySelector('[data-provider="AMLL"] .BL-ProviderName'));
          check(m.selected.at(-1)==='AMLL'&&provider.matches(':popover-open'),'row immediately selects and stays open');
          check(provider.querySelector('[data-provider="AMLL"]').getAttribute('aria-pressed')==='true','check moves');
          insetRows(provider);
          check(providerButton.getAttribute('aria-label')==='Lyrics provider: AMLL'&&tooltips[0].content==='Lyrics provider: AMLL','current provider tooltip');
          check(first.root.firstElementChild.textContent==='AMLL','credit follows provider switch');
          const focused=provider.querySelector('[data-provider="AMLL"]');focused.focus();m.SongLyricsLoaded.fire();check(document.activeElement===focused,'refresh preserves focused provider row');
          // Clear this song's cache: divider, button and its own status end the menu.
          const clearSong=provider.querySelector('.BL-ClearSong'),[clearDivider,clearLast,clearStatus]=[...provider.children].slice(-3);
          check(clearDivider.tagName==='DIV'&&clearDivider.className==='BL-MenuDivider'&&clearDivider.getAttribute('role')==='separator'&&clearLast===clearSong&&clearStatus.tagName==='P'&&clearStatus.getAttribute('role')==='status'&&clearStatus!==quick.querySelector('[role=status]'),'provider menu ends with divider, clear button and status');
          check(clearSong.type==='button'&&clearSong.textContent==="Clear this song's cache"&&!clearSong.hasAttribute('disabled'),'clear button text and never natively disabled');
          const clearState=()=>clearSong.getAttribute('aria-disabled'),settled=async()=>{await frame()};
          m.clearSong.available=false;m.SongLyricsLoaded.fire();check(clearState()==='true','unavailable song disables clear');
          clearSong.focus();click(clearSong);check(m.clearSong.calls===0,'unavailable click does nothing');
          m.clearSong.available=true;m.SongLyricsLoaded.fire();check(clearState()==='false','available song enables clear');
          click(clearSong);check(m.clearSong.calls===1&&clearState()==='true'&&clearStatus.textContent==='','click starts clearing');
          click(clearSong);check(m.clearSong.calls===1,'second click while clearing does nothing');
          m.SongLyricsLoaded.fire();m.SongChanged.fire();check(clearState()==='true','signals while clearing keep it unavailable');
          m.clearSong.resolve({removed:3,failed:false});await settled();
          check(clearStatus.textContent==='Cache cleared. Fetching again.'&&clearState()==='true','success reports and waits for lyrics');
          click(clearSong);check(m.clearSong.calls===1,'click while loading does nothing');
          m.SongLyricsLoaded.fire();check(clearState()==='false'&&clearStatus.textContent==='Cache cleared. Fetching again.','lyrics loaded re-enables clear');
          click(clearSong);m.clearSong.reject(Error('fixture'));await settled();
          check(m.clearSong.calls===2&&clearStatus.textContent==='Could not clear the cache on this device.'&&clearState()==='false','rejection reports and re-enables');
          m.SongChanged.fire();check(clearStatus.textContent==='','song change clears status');
          click(clearSong);m.clearSong.resolve({removed:0,failed:true});await settled();
          check(m.clearSong.calls===3&&clearStatus.textContent==='Could not clear the cache on this device.'&&clearState()==='false','failed result reports and re-enables');
          check(document.activeElement===clearSong,'focus stays on clear button through the flow');
          click(providerButton);click(providerButton);check(provider.matches(':popover-open')&&clearStatus.textContent==='','opening the menu while idle clears status');
          m.SetSong(undefined,[]);check(provider.matches(':popover-open')&&provider.querySelector('button').disabled&&provider.textContent.includes('No lyrics for this song'),'empty state refresh stays open');
          check(first.root.firstElementChild.hidden&&first.root.firstElementChild.getClientRects().length===0,'no lyrics hides credit without layout space');
          insetRows(provider);
          check(tooltips[0].content==='Lyrics provider','empty tooltip');
          m.SetSong(choices[0],choices);click(quickButton);
          check(shown().length===1&&quick.matches(':popover-open')&&!provider.matches(':popover-open'),'only one menu within surface');
          insetRows(quick);
          const allSettings=button(quick,'All settings'),separator=quick.querySelector(':scope > [role="separator"]');
          check(separator?.tagName==='DIV'&&allSettings.previousElementSibling===separator&&separator.parentElement===quick,'All settings has its own preceding separator');
          check(getComputedStyle(allSettings).borderTopWidth==='0px','All settings has no top border');
          const separatorStyle=getComputedStyle(separator),quickStyle=getComputedStyle(quick);
          near(separator.getBoundingClientRect().width,quick.clientWidth-parseFloat(quickStyle.paddingLeft)-parseFloat(quickStyle.paddingRight),'separator spans menu inner width');
          near(parseFloat(separatorStyle.marginTop),4,'separator top margin');near(parseFloat(separatorStyle.marginBottom),4,'separator bottom margin');
          check(separatorStyle.backgroundColor===quickStyle.borderTopColor,'separator uses menu border color');
          check([...quick.querySelectorAll('.BL-Stepper button')].every(button=>parseFloat(getComputedStyle(button).borderRadius)>0),'stepper buttons retain rounded corners');
          check(quick.textContent.includes('Offset (s)')&&quick.textContent.includes('Text size')&&button(quick,'All settings'),'all quick rows exist');
          check(getComputedStyle(quick.querySelector('h3')).fontSize==='14px'&&getComputedStyle(quick.querySelector('h3')).fontWeight==='700'&&getComputedStyle(quick.querySelector('.BL-QuickRow')).fontWeight==='600','compact modal title/label hierarchy');
          const conversions=control(quick,'Conversions'),follow=control(quick,'Auto-follow'),background=control(quick,'Background');
          const steppers=[...quick.querySelectorAll('.BL-Stepper')];
          const minus=stepper=>stepper.querySelector('button'),plus=stepper=>stepper.querySelector('button:last-child');
          const output=stepper=>stepper.querySelector('output').value;
          if(future){
            check([...quick.querySelectorAll('input,select,.BL-Stepper button')].every(el=>el.disabled),'future settings disable every quick edit');
            click(button(quick,'All settings'));await frame();check(form,'All settings still available read-only');
            check(form.querySelector('#JEL-FullLyrics-TimingOffset').disabled&&form.querySelector('#JEL-FullLyrics-Layout-primaryRatio').disabled&&form.querySelector('#JEL-FullLyrics-ConversionsEnabled').disabled,'modal read-only matches');
            check(form.querySelector('#JEL-NowPlaying-Layout-cardHeight').disabled,'card height is read-only with future presentation settings');
            const clearOffsets=form.querySelector('#BL-ClearSongOffsets');click(clearOffsets);click(clearOffsets);
            check(clearOffsets.getAttribute('aria-disabled')==='true'&&clearOffsets.textContent==='Clear'&&data.get('JustEnoughLyrics/SongOffsets')===JSON.stringify({version:999}),'future song offsets cannot be cleared');
          }else{
            for(let i=0;i<6;i++)click(plus(steppers[0]));check(output(steppers[0])==='0.3'&&t.get('FullLyrics')===.3,'offset rounds every step');
            click(plus(steppers[1]));check(p.getLayout('FullLyrics').primaryRatio===1.05,'size writes ratio');
            conversions.checked=true;change(conversions);check(p.isRomanized('FullLyrics','Japanese')&&p.getConversions('FullLyrics').enabled,'conversion enables language/master');
            p.setRomanized('FullLyrics','Chinese',true);conversions.checked=false;change(conversions);
            check(!p.getConversions('FullLyrics').languages.Japanese.enabled&&p.getConversions('FullLyrics').enabled&&p.isRomanized('FullLyrics','Chinese'),'conversion off preserves master and other language');
            let profile=p.getConversions('FullLyrics');profile.languages.Japanese.enabled=true;profile.enabled=false;p.saveConversions('FullLyrics',profile);
            check(!conversions.checked,'effective off while master off');conversions.checked=true;change(conversions);check(p.isRomanized('FullLyrics','Japanese'),'remembered language re-enables master');
            follow.checked=false;change(follow);background.value='static';change(background);
            const saved=JSON.parse(data.get('JustEnoughLyrics/Presentation')).profiles.FullLyrics;
            check(saved.layout.primaryRatio===1.05&&saved.layout.follow===false&&saved.background.mode==='static','quick writes canonical storage');
            check(JSON.parse(data.get('JustEnoughLyrics/Timing')).offsets.FullLyrics===.3,'offset canonical storage');
            click(button(quick,'All settings'));await frame();check(form&&!quick.matches(':popover-open'),'All settings closes before opening modal');
            check(form.querySelector('#JEL-FullLyrics-TimingOffset').value==='0.3'&&form.querySelector('#JEL-FullLyrics-Layout-primaryRatio').value==='1.05'&&!form.querySelector('#JEL-FullLyrics-Layout-follow').checked&&form.querySelector('#JEL-FullLyrics-Background-mode').value==='static'&&form.querySelector('#JEL-FullLyrics-Japanese').checked,'modal reopens with quick values');
            const write=(id,value,event='input')=>{const el=form.querySelector(id);if(el.type==='checkbox')el.checked=value;else el.value=value;el.dispatchEvent(new Event(event,{bubbles:true}))};
            write('#JEL-FullLyrics-TimingOffset','.4');write('#JEL-FullLyrics-Layout-primaryRatio','1.1');write('#JEL-FullLyrics-Layout-follow',true,'change');write('#JEL-FullLyrics-Background-mode','off','change');write('#JEL-FullLyrics-Japanese',false,'change');
            modal.remove();click(quickButton);
            check(output(steppers[0])==='0.4'&&output(steppers[1])==='1.1'&&follow.checked&&background.value==='off'&&!conversions.checked,'menu reads modal writes on reopen');
            m.SaveTimingOffset('FullLyrics',29.99);click(plus(steppers[0]));check(t.get('FullLyrics')===30&&plus(steppers[0]).disabled,'offset upper clamp');
            m.SaveTimingOffset('FullLyrics',-29.99);click(minus(steppers[0]));check(t.get('FullLyrics')===-30&&minus(steppers[0]).disabled,'offset lower clamp');
            m.SaveLayoutField('FullLyrics','primaryRatio',1.99);click(plus(steppers[1]));check(p.getLayout('FullLyrics').primaryRatio===2&&plus(steppers[1]).disabled,'size upper clamp');
            m.SaveLayoutField('FullLyrics','primaryRatio',.51);click(minus(steppers[1]));check(p.getLayout('FullLyrics').primaryRatio===.5&&minus(steppers[1]).disabled,'size lower clamp');
            m.SetSong(lyric('Spotify','Static',false,undefined));check(follow.disabled,'static follow matches disabled modal');
            m.SetSong({...choices[0],RomanizedLanguage:undefined});check(conversions.disabled&&!conversions.checked,'nonconvertible off/disabled');
            m.SetSong({...choices[0],RomanizedLanguage:'Chinese'});check(!conversions.disabled&&conversions.checked,'song refresh reads current language');
            m.SetSong({...choices[0],RomanizedLanguage:'Korean'},choices,m.SongLyricsLoaded);check(!conversions.checked,'lyrics refresh reads new language');
            failStorage=true;conversions.checked=true;change(conversions);check(!conversions.checked&&quick.querySelector('[role=status]').textContent,'failed save restores live state');failStorage=false;
            document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));check(!shown().length&&document.activeElement===quickButton&&quickButton.getAttribute('aria-expanded')==='false','Escape closes and restores focus');
            click(providerButton);click(provider.querySelector('h3'));check(provider.matches(':popover-open'),'inside click never closes');click(document.body);check(!shown().length,'outside click closes');
            click(providerButton);click(providerButton);check(!shown().length,'trigger toggles closed');
            click(quickButton);click(second.buttons[0]);check(shown().length===1&&second.panels[0].matches(':popover-open'),'only one menu across overlapping surfaces');
            document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
            // Keep an open menu during native fullscreen entry; the CDP hook
            // supplies a trusted user gesture, rather than faking fullscreenElement.
            click(quickButton);window.fixtureReady=true;await new Promise(resolve=>window.fixtureFullscreen=resolve);await frame();
            check(document.fullscreenElement===first.host,'real fullscreen entered');
            check(document.fullscreenElement.contains(quick)&&quick.matches(':popover-open'),'menu renders within fullscreen element');
            const bounds=quick.getBoundingClientRect();check(bounds.left>=0&&bounds.top>=0&&bounds.right<=innerWidth&&bounds.bottom<=innerHeight,'menu stays inside viewport');
            // Simulate the fullscreen-only view being disposed on exit. The
            // deferred All settings action must still open its modal afterwards.
            document.addEventListener('fullscreenchange',()=>{if(!document.fullscreenElement)first.maid.Destroy()},{once:true});
            click(button(quick,'All settings'));await frame();await frame();
            check(!document.fullscreenElement&&form?.isConnected&&!shown().length,'All settings exits fullscreen before opening modal after view disposal');
          }
          modal.remove();for(const view of mounted)view.maid.Destroy();
          check(!document.querySelector('.BL-CornerControls,.BL-CornerMenu:popover-open'),'Maid removes DOM and open popovers');
          check(m.SongChanged.size===0&&m.SongLyricsLoaded.size===0,'Maid disconnects song signals');
          check(tooltips.slice(0,14).every(t=>t.destroyed)&&tooltips.slice(0,14).filter(t=>/^Show lyrics/.test(t.content)).length===8,'Maid destroys corner and step tooltips of both views');
          const writes=data.size;m.SongChanged.fire();m.SongLyricsLoaded.fire();first.buttons.forEach(click);check(!shown().length&&data.size===writes,'disposed listeners cannot reopen menus');
          fixtureGlobalMaid.Destroy();document.title='CORNER_CONTROLS_PASS';
        }catch(error){document.title='CORNER_CONTROLS_FAIL '+error.stack;window.fixtureReady=true}
        window.jelTestComplete(document.title);
      });`;
      assert.doesNotMatch(script,/[^\x00-\x7f]/,'fixture scripts remain ASCII without a charset');
      const file=path.join(directory,'fixture-'+future+'.html');
      await writeFile(file,'<!doctype html><style>'+css+'</style><body><script>'+script.replaceAll('</script','<\\/script')+'</script>');
      const result=await runFocusedFixture(chrome,file,path.join(directory,'profile-'+future),future?undefined:async send=>{
        await send('Runtime.evaluate',{expression:'new Promise(resolve=>{const wait=()=>window.fixtureReady?resolve():requestAnimationFrame(wait);wait()})',awaitPromise:true});
        const title=await send('Runtime.evaluate',{expression:'document.title'});
        assert.doesNotMatch(title.result.value,/CORNER_CONTROLS_FAIL/,title.result.value);
        await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
        await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
        const focus=await send('Runtime.evaluate',{expression:'document.activeElement.getAttribute("aria-label")'});
        assert.equal(focus.result.value,'Increase text size','native Tab reaches the next enabled control in DOM order');
        const entered=await send('Runtime.evaluate',{expression:'document.querySelector(".Root__main-view").requestFullscreen()',userGesture:true,awaitPromise:true});
        assert.ok(!entered.exceptionDetails,JSON.stringify(entered.exceptionDetails));
        await send('Runtime.evaluate',{expression:'window.fixtureFullscreen()'});
      });
      assert.match(result,/CORNER_CONTROLS_PASS/,result);
    }
  }finally{
    assert.ok(directory.startsWith(path.resolve(tmpdir())+path.sep)&&path.basename(directory).startsWith('jel-corners-'));
    await rm(directory,{recursive:true,force:true,maxRetries:3});
  }
});

test('song offset popup: steps, drafts, targets, trusted blur order, failures and teardown', {skip:!chrome}, async()=>{
  const code=await buildCornerFixture();
  const css=['Extension/Source/Stylings/ProviderControls.scss','Extension/Source/LyricViews/Page/style.scss'].map(file=>sass.compile(file).css).join('\n')+
    '\n:root button:not([data-theme-exempt]):not([data-theme-plain]) { border-radius: 8px !important; }';
  const script=`(()=>{
    const data=new Map();let failStorage=false,writes=0;
    Object.defineProperty(globalThis,'localStorage',{value:{getItem:key=>data.get(key)??null,setItem:(key,value)=>{if(failStorage)throw Error('quota');writes++;data.set(key,value)},removeItem:key=>{if(failStorage)throw Error('quota');writes++;data.delete(key)}},configurable:true});
    if(location.hash==='#future')data.set('JustEnoughLyrics/SongOffsets','{"version":2}');
    class Maid{items=[];Give(item){this.items.push(item);return item}Destroy(){for(const item of this.items.splice(0)){if(typeof item==='function')item();else if(item.Disconnect)item.Disconnect();else item.remove()}}}
    globalThis.fixtureGlobalMaid=new Maid();
    const tooltips=[];
    globalThis.fixtureSpotify={TippyProps:{},PopupModal:{display(){},hide(){}},Tippy(button,props){
      const popup={button,content:props.content,appendTo:props.appendTo,trigger:props.trigger,destroyed:false,hides:0,setContent(value){this.content=value},hide(){this.hides++},destroy(){this.destroyed=true}};
      tooltips.push(popup);return popup;
    }};
    ${code}
    const m=cornerModule,uri='spotify:track:fixture1',other='spotify:track:fixture2';
    const lyric=(name,song,type='Line')=>({Type:type,Source:{Provider:name,...(song?{SongUri:song}:{})}});
    const mount=()=>{
      const host=document.createElement('div');host.className='Root__main-view';host.style.cssText='width:760px;height:360px;position:relative;container-type:size';
      const area=document.createElement('div');area.className='Content';area.style.cssText='position:absolute;inset:0';host.append(area);document.body.append(host);
      const maid=new Maid();m.SetupProviderControls(area,maid);
      const root=area.querySelector('.BL-CornerControls'),buttons=[...root.querySelectorAll(':scope > button')],panels=[...root.querySelectorAll(':scope > .BL-CornerMenu')],song=panels[2];
      const [m1,m01,p01,p1]=song.querySelectorAll('.BL-SongOffsetRow button');
      return {host,maid,root,buttons,panels,song,m1,m01,p01,p1,button:buttons[2],field:song.querySelector('input'),text:song.querySelector('[role=status]'),reset:song.querySelector('.BL-ResetOffset')};
    };
    const fx=globalThis.fx={m,data,tooltips,uri,other,lyric,mount,
      get writes(){return writes},set fail(value){failStorage=value},
      saved:(song=uri,provider='Spicy')=>m.SongOffsets.get(song,provider),
      // Fresh song state with the menu open; the store itself is kept real.
      start(saved=0,song=uri,provider='Spicy'){
        failStorage=false;m.SetSong(undefined,[]);m.SongOffsets.clear();if(saved)m.SongOffsets.set(song,provider,saved);
        const choices=[lyric('Spicy',song),lyric('Musixmatch',song)];m.SetSong(choices.find(l=>l.Source.Provider===provider),choices,m.SongLyricsLoaded);
        if(!fx.v.song.matches(':popover-open'))fx.v.button.click();writes=0;
      },
      type(text){fx.v.field.focus();fx.v.field.value=text;fx.v.field.dispatchEvent(new Event('input',{bubbles:true}))},
      key(key){fx.v.field.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}))},
      at(element){const r=element.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}},
      state(){const v=fx.v;return {value:v.field.value,text:v.text.textContent,saved:fx.saved(),writes,invalid:v.field.getAttribute('aria-invalid'),open:v.song.matches(':popover-open'),focused:document.activeElement===v.field}},
      enabled(){const v=fx.v;return [v.m1,v.m01,v.field,v.p01,v.p1,v.reset].map(el=>el.disabled?0:1).join('')}};
    fx.v=mount();jelTestComplete('SONG_POPUP_READY');
  })();`;
  assert.doesNotMatch(script,/[^\x00-\x7f]/,'fixture scripts remain ASCII without a charset');
  const directory=await mkdtemp(path.join(tmpdir(),'jel-corners-'));
  const page=future=>'<!doctype html><style>'+css+'</style><body style="background:#000;font-family:sans-serif"><script>'+(future?'location.hash="future";':'')+script.replaceAll('</script','<\\/script')+'</script>';
  const run=async(name,html,steps)=>{
    const file=path.join(directory,name+'.html');await writeFile(file,html);
    const outcome=await runFocusedFixture(chrome,file,path.join(directory,'profile-'+name),async send=>{
      await send('Runtime.evaluate',{expression:'new Promise(resolve=>{const wait=()=>window.fx?.v?resolve():requestAnimationFrame(wait);wait()})',awaitPromise:true});
      const run=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(expression+' '+(r.exceptionDetails.exception?.description||r.exceptionDetails.text));return r.result.value};
      const press=async(key,windowsVirtualKeyCode,modifiers=0)=>{for(const type of ['keyDown','keyUp'])await send('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode,modifiers})};
      const mouse=async(type,point)=>send('Input.dispatchMouseEvent',{type,...point,button:'left',buttons:type==='mousePressed'?1:0,clickCount:1});
      const click=async element=>{const point=typeof element==='string'?await run('fx.at('+element+')'):element;await mouse('mousePressed',point);await mouse('mouseReleased',point)};
      const type=async text=>{await run('fx.v.field.focus(),fx.v.field.select()');await send('Input.insertText',{text})};
      await steps({send,run,press,click,type,state:()=>run('fx.state()'),is:async(expected,message)=>{const state=await run('fx.state()');for(const [key,value] of Object.entries(expected))assert.deepEqual(state[key],value,message+': '+key+' '+JSON.stringify(state))}});
    });
    assert.equal(outcome,'SONG_POPUP_READY');
  };
  try {
    await run('live',page(false),async({send,run,press,click,type,is})=>{
      // Layout, names and tooltips.
      await run('fx.start()');
      assert.deepEqual(await run(`(()=>{const v=fx.v,r=el=>el.getBoundingClientRect(),row=[v.m1,v.m01,v.field.parentElement,v.p01,v.p1].map(r),panel=r(v.song),line=parseFloat(getComputedStyle(v.text).lineHeight);
        const lines=[];for(const text of ['Lyrics show 29.999 s earlier','Enter seconds from \\u221230 to 30.','Invalid number discarded.','Could not save the offset on this device.','Song offsets require a newer version.','No synced lyrics for this song.']){const old=v.text.textContent;v.text.textContent=text;lines.push(v.text.clientHeight<line*2);v.text.textContent=old}
        v.field.value='\\u221229.999';const fits=v.field.scrollWidth<=v.field.clientWidth;v.field.value='0';
        return {panel:panel.width,field:row[2].width,oneRow:row.every(b=>Math.abs(b.top-row[0].top)<1&&Math.abs(b.height-32)<1),equal:[0,1,3,4].every(i=>Math.abs(row[i].width-row[0].width)<1),
          inside:row.every(b=>b.left>=panel.left&&b.right<=panel.right),gaps:row.slice(1).every((b,i)=>b.left>row[i].right),buttons:[v.m1,v.m01,v.p01,v.p1].every(b=>b.scrollWidth<=b.clientWidth),fits,lines:lines.every(Boolean),
          rightmost:v.root.lastElementChild===v.song&&Math.abs(r(v.button).right-r(v.root).right)<1,labels:[v.m1,v.m01,v.p01,v.p1].map(b=>b.textContent+':'+b.getAttribute('aria-label')).join('|'),
          field:row[2].width,mode:v.field.inputMode,name:v.field.getAttribute('aria-label'),focus:document.activeElement===v.m1,
          tips:fx.tooltips.slice(3).map(t=>t.content+':'+(t.appendTo()===v.song&&v.song.contains(t.button))).join('|'),overflow:getComputedStyle(v.song).overflow}})()`),
      {panel:264,field:86,oneRow:true,equal:true,inside:true,gaps:true,buttons:true,fits:true,lines:true,rightmost:true,
        labels:'\u22121:Show lyrics 1 s earlier|\u22120.1:Show lyrics 0.1 s earlier|+0.1:Show lyrics 0.1 s later|+1:Show lyrics 1 s later',
        mode:'decimal',name:'Song offset in seconds',focus:true,
        tips:'Show lyrics 1 s earlier:true|Show lyrics 0.1 s earlier:true|Show lyrics 0.1 s later:true|Show lyrics 1 s later:true',overflow:'visible'});
      // Every button, with real clicks.
      for(const [name,saved,value,text] of [['p1',1,'+1','Lyrics show 1 s later'],['p01',1.1,'+1.1','Lyrics show 1.1 s later'],['m1',.1,'+0.1','Lyrics show 0.1 s later'],['m01',0,'0','No offset for this song'],['m01',-.1,'\u22120.1','Lyrics show 0.1 s earlier'],['reset',0,'0','No offset for this song']]) {
        await click('fx.v.'+name);await is({saved,value,text,open:true},name);
      }
      assert.equal(await run('fx.enabled()'),'111110','Reset is disabled at zero');
      await run('fx.start(30)');assert.equal(await run('fx.enabled()'),'111001','plus is disabled at the upper limit');
      await run('fx.start(-30)');assert.equal(await run('fx.enabled()'),'001111','minus is disabled at the lower limit');
      // Enter, invalid Enter, then blur.
      await run('fx.start()');await type('4.069');await is({saved:0,writes:0,value:'4.069'},'typing saves nothing');
      await press('Enter',13);await is({saved:4.069,writes:1,value:'+4.069',focused:true},'Enter saves milliseconds');
      await click('fx.v.p01');await is({saved:4.169,writes:2},'Enter then step commits once');
      await type('1,5');await press('Enter',13);await is({saved:4.169,writes:2,value:'1,5',invalid:'true',text:'Enter seconds from \u221230 to 30.'},'invalid Enter keeps the text');
      await run('fx.v.field.blur()');await is({saved:4.169,writes:2,value:'+4.169',invalid:null,text:'Invalid number discarded.'},'invalid blur restores');
      await type('\u22122');await press('Tab',9);await is({saved:-2,writes:3,focused:false},'Tab away saves a valid draft');
      // Clicking in replaces the saved value; a second click only moves the caret.
      const insert=text=>send('Input.insertText',{text});
      await run("fx.start(.2),fx.v.m1.focus()");await click('fx.v.field');await insert('4');await is({value:'4',writes:0},'click then type replaces');
      await press('Enter',13);await insert('5');await press('Enter',13);await is({saved:5,writes:2},'typing after Enter replaces');
      await run('fx.v.m1.focus()');await click('fx.v.field');await click('fx.v.field');
      assert.equal(await run('fx.v.field.selectionStart===fx.v.field.selectionEnd'),true,'second click places the caret');
      await run('fx.start(-2)');
      // Escape belongs to the draft first, then to the menu.
      await type('7');await press('Escape',27);await is({saved:-2,writes:0,value:'\u22122',open:true,focused:true},'Escape drops the draft only');
      const hides=await run('fx.tooltips.slice(3,7).map(t=>t.hides)');
      await press('Escape',27);await is({saved:-2,writes:0,open:false},'second Escape closes');
      assert.deepEqual(await run('fx.tooltips.slice(3,7).map(t=>t.hides)'),hides.map(n=>n+1),'closing hides the step tooltips');
      assert.equal(await run('document.activeElement===fx.v.button'),true);
      // Target changes that arrive while the field has focus never save.
      for(const [change,label] of [["m.SetSong(undefined,[])",'song change'],["m.SetSong(fx.lyric('Spicy',fx.other),[],m.SongLyricsLoaded)",'other song'],["m.SelectLyricsProvider('Musixmatch')",'provider switch'],["m.SetSong(fx.lyric('Spicy',fx.uri,'Static'),[],m.SongLyricsLoaded)",'static lyrics']]) {
        await run('fx.start(1)');await type('9');await run('(()=>{const m=fx.m;'+change+'})()');
        await is({writes:0,saved:1,invalid:null},label);assert.notEqual((await run('fx.state()')).value,'9',label);
        await run('fx.v.field.blur()');await press('Escape',27);assert.equal(await run('fx.writes'),0,label+' then blur');
        assert.equal(await run("fx.saved(fx.other)+fx.saved(fx.uri,'Musixmatch')"),0,label+' leaves others alone');
      }
      // A reload empties SongLyrics without an event, then announces the result.
      await run('fx.start(1)');await type('9');await run("fx.m.SetSong(undefined,undefined,{fire(){}})");await is({value:'9',text:'Lyrics show 1 s later'},'pending reload keeps the draft');
      assert.equal(await run("fx.v.button.classList.contains('BL-HasSongOffset')"),true);
      await run("fx.m.SetSong(fx.lyric('Spicy',fx.uri),[],fx.m.SongLyricsLoaded)");await is({value:'9',writes:0},'reload to the same target keeps the draft');
      await run("fx.m.SongOffsets.set(fx.uri,'Spicy',2)");await is({value:'9',text:'Lyrics show 2 s later'},'an update for the target keeps the draft');
      await run("fx.m.SetSong(undefined,undefined,{fire(){}})");await press('Enter',13);await is({saved:9,value:'+9'},'a draft saves to the kept target during a reload');
      await type('5');await run("fx.m.SetSong(fx.lyric('Musixmatch',fx.uri),[],fx.m.SongLyricsLoaded)");await is({value:'0',saved:9},'reload to another provider drops the draft');
      await insert('25');await press('Tab',9);
      assert.equal(await run("fx.saved(fx.uri,'Musixmatch')"),0,'the rest of the typing never reaches the new provider');
      // Trusted focus changes: the draft settles before the pressed control acts.
      await run('fx.start(1)');await run("fx.log=[],fx.m.SongOffsets.subscribe(()=>fx.log.push(fx.saved()))");
      await type('4.069');await click('fx.v.p01');await is({saved:4.169,writes:2,text:'Lyrics show 4.169 s later'},'draft then step');
      assert.deepEqual(await run('fx.log'),[4.069,4.169],'the draft is saved once, then the step');
      await run('fx.start(1)');await type('x');await click('fx.v.p01');await is({saved:1.1,writes:1,text:'Lyrics show 1.1 s later'},'invalid draft then step');
      await run('fx.start()');assert.equal(await run('fx.enabled()'),'111110');await type('4');assert.equal(await run('fx.enabled()'),'111111','a valid draft enables Reset');
      await click('fx.v.reset');await is({saved:0,writes:2,value:'0'},'draft then Reset');
      await run('fx.start(30)');await type('4');assert.equal(await run('fx.enabled()'),'111111','a valid draft enables plus');
      await click('fx.v.p1');await is({saved:5,writes:2},'draft then step at the old limit');
      await run('fx.start(30)');await type('x');assert.equal(await run('fx.enabled()'),'111001','an invalid draft uses the saved value');
      await run('fx.start(1)');await type('4');await run("fx.fail=true;fx.v.field.addEventListener('blur',()=>setTimeout(()=>{fx.blurText=fx.v.text.textContent;fx.fail=false}),{once:true})");
      const step=await run('fx.at(fx.v.p01)');
      await send('Input.dispatchMouseEvent',{type:'mousePressed',...step,button:'left',buttons:1,clickCount:1});await run('new Promise(resolve=>setTimeout(resolve,20))');
      assert.deepEqual(await run('fx.at(fx.v.p01)'),step,'a new message does not move the pressed button');
      await send('Input.dispatchMouseEvent',{type:'mouseReleased',...step,button:'left',buttons:0,clickCount:1});
      assert.equal(await run('fx.blurText'),'Could not save the offset on this device.');await is({saved:1.1,writes:1,text:'Lyrics show 1.1 s later'},'failed draft then step uses the saved value');
      await run('fx.start(1)');await run('fx.fail=true');await click('fx.v.p01');await is({saved:1,value:'+1',text:'Could not save the offset on this device.'},'failed step');
      await type('3');await press('Enter',13);await is({saved:1,value:'+1',text:'Could not save the offset on this device.'},'failed Enter');await run('fx.fail=false');
      // Another corner menu, and a click outside whose own action changes song.
      await run('fx.start(1)');await type('6');await click('fx.v.buttons[1]');await is({saved:6,writes:1,open:false},'draft then another menu');
      assert.equal(await run("fx.v.panels[1].matches(':popover-open')"),true);
      await run('fx.start(1)');await type('8');await run("window.addEventListener('click',()=>fx.m.SetSong(fx.lyric('Spicy',fx.other),[],fx.m.SongLyricsLoaded),{once:true,capture:true})");
      await click({x:20,y:20});await is({saved:8,writes:1,open:false},'draft then outside click that changes the song');assert.equal(await run('fx.saved(fx.other)'),0);
      await run('fx.start(1)');await type('8');await run('fx.v.button.click()');await is({saved:8,writes:1,open:false},'closing by script settles once');
      // The corner button stays right while the menu is closed.
      const corner=()=>run("(()=>{const v=fx.v,b=v.button,box=b.getBoundingClientRect();return [b.getAttribute('aria-label'),fx.tooltips[2].content,b.classList.contains('BL-HasSongOffset'),getComputedStyle(b,'::after').content!=='none',box.width,box.height].join()})()");
      const plain='Song offset,Song offset,false,false,40,40';
      assert.equal(await corner(),'Song offset: +8 s,Song offset: +8 s,true,true,40,40');
      await run("fx.m.SelectLyricsProvider('Musixmatch')");assert.equal(await corner(),plain);
      await run("fx.m.SongOffsets.set(fx.uri,'Musixmatch',-.2)");assert.equal(await corner(),'Song offset: \u22120.2 s,Song offset: \u22120.2 s,true,true,40,40');
      await run("fx.m.SetSong(fx.lyric('Musixmatch',fx.other),[])");assert.equal(await corner(),plain);
      await run("fx.m.SetSong(fx.lyric('Musixmatch',fx.uri),[],fx.m.SongLyricsLoaded)");assert.match(await corner(),/^Song offset: /);
      await run('fx.m.SongOffsets.clear()');assert.equal(await corner(),plain);
      // No target: the menu still opens.
      for(const lyrics of ['undefined',"fx.lyric('Spicy',fx.uri,'Static')","fx.lyric('Spicy')"]) {
        await run('fx.m.SetSong('+lyrics+',[])');await run('fx.v.button.click()');
        await is({open:true,text:'No synced lyrics for this song.',value:'0'},lyrics);assert.equal(await run('fx.enabled()'),'000000',lyrics);
        await press('Escape',27);await is({open:false},lyrics);
      }
      // Native fullscreen re-promotes the popover without ending the draft.
      await run('fx.start(1)');await type('5');
      await send('Runtime.evaluate',{expression:'fx.v.host.requestFullscreen()',userGesture:true,awaitPromise:true});await run('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
      assert.equal(await run('document.fullscreenElement===fx.v.host&&fx.tooltips.slice(3,7).every(t=>document.fullscreenElement.contains(t.appendTo()))'),true);
      await is({open:true,value:'5',writes:0,focused:true},'fullscreen keeps the draft');
      await run('document.exitFullscreen()');await run('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');await is({open:true,value:'5',writes:0,focused:true},'leaving fullscreen keeps the draft');
      // A narrower fullscreen element makes the open panel move in the DOM.
      await run("void document.body.append(Object.assign(document.createElement('div'),{id:'narrow'}))");
      await send('Runtime.evaluate',{expression:"document.querySelector('#narrow').requestFullscreen()",userGesture:true,awaitPromise:true});await run('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
      assert.equal(await run("fx.v.song.parentElement.id"),'narrow');await is({open:true,saved:5,writes:1},'the browser leaves a field outside the fullscreen element, which saves once');
      await type('6');
      await run('document.exitFullscreen()');await run('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');await is({open:true,value:'6',saved:5,writes:1,focused:true},'moving the open panel back keeps the draft');
      assert.equal(await run('fx.v.button.nextElementSibling===fx.v.song'),true);
      // Teardown drops a draft, also when the owner removes the DOM first.
      for(const teardown of ['fx.v.maid.Destroy()','fx.v.host.remove(),fx.v.maid.Destroy()','(fx.v.host.remove(),setTimeout(()=>fx.v.maid.Destroy(),5))']) {
        await run('fx.start(1)');await type('5');const first=await run('fx.tooltips.length-7');
        await run('void('+teardown+')');await run('new Promise(resolve=>setTimeout(resolve,20))');
        assert.deepEqual(await run('[fx.writes,fx.saved(),fx.v.root.isConnected,fx.tooltips.slice('+first+').every(t=>t.destroyed),fx.m.SongChanged.size,fx.m.SongLyricsLoaded.size]'),[0,1,false,true,0,0],teardown);
        await run("(()=>{const text=fx.v.text.textContent;fx.m.SongOffsets.set(fx.uri,'Spicy',2);fx.v.p1.click();if(fx.v.text.textContent!==text||fx.saved()!==2)throw Error('a removed view still reacts')})()");
        await run('void(fx.v=fx.mount())');
      }
    });
    await run('future',page(true),async({run,is})=>{
      await run("fx.m.SetSong(fx.lyric('Spicy',fx.uri),[],fx.m.SongLyricsLoaded);fx.v.button.click()");
      await is({open:true,text:'Song offsets require a newer version.',value:'0'},'read-only');assert.equal(await run('fx.enabled()'),'000000');
      assert.equal(await run("fx.data.get('JustEnoughLyrics/SongOffsets')"),'{"version":2}');
    });
  } finally {
    assert.ok(directory.startsWith(path.resolve(tmpdir())+path.sep)&&path.basename(directory).startsWith('jel-corners-'));
    await rm(directory,{recursive:true,force:true,maxRetries:3});
  }
});
