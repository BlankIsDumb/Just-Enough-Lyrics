import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {chrome} from './chrome-path.mjs';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {buildVocalFixture} from './renderer-fixture.mjs';
test('real controllers retain cases/lifetime; universal cue eligibility removes work/space without bypassing manual grace', {skip:!chrome},async()=>{
  const {code,css}=await buildVocalFixture(undefined,true);
  const script=`(async()=>{${code}
    const {VocalController,CueController,RenderScheduler,LyricsScroller,ClassicRendering,ApplyTextPreset,CreateRenderingCounters,NormalizeLyrics,NormalizeAnnotations,AlignJapanese,LayoutVoice,EffectCurve}=fixtureModule;
    const check=(ok,message)=>{if(!ok)throw Error(message)},owned=[];
    const shell=document.createElement('div');shell.className='shell';
    const scroll=document.createElement('div');scroll.className='LyricsScrollContainer';shell.append(scroll);
    const lyrics=document.createElement('div');lyrics.className='Lyrics NaturallyAlignedLeft';scroll.append(lyrics);document.body.append(shell);
    const source=[{Text:'ก',StartTime:1,EndTime:1.5,IsPartOfWord:true},{Text:'ิ',StartTime:1.5,EndTime:2,IsPartOfWord:true},{Text:'ดี ',StartTime:3,EndTime:4,IsPartOfWord:false}];
    const part={StartTime:.75,EndTime:4,Syllables:source};
    const doc=NormalizeLyrics({Type:'Syllable',StartTime:.75,EndTime:4,Content:[{Type:'Vocal',Lead:part,Background:[part,part]}]});
    const counters=CreateRenderingCounters(),minimal=ApplyTextPreset({...ClassicRendering},'minimal');
    try{
      const group=document.createElement('button');group.className='VocalsGroup AlignedOpposite';lyrics.append(group);
      const controllers=doc.groups[0].voices.map(voice=>{const v=new VocalController(group,doc,voice,minimal,counters);owned.push(v);return v});
      const roots=[...group.querySelectorAll('.Vocals')];
      check(roots.length===3,'borrowed roots constructed without self-parenting');
      let clicks=0;controllers.forEach(v=>v.RequestedTimeSkip.Connect(()=>clicks++));
      const cueRoot=document.createElement('button');cueRoot.className='VocalsGroup';lyrics.append(cueRoot);
      const cue=new CueController(cueRoot,{Type:'Interlude',StartTime:0,EndTime:.75},{threshold:2,motion:false},counters,2);owned.push(cue);
      let cueSkips=0;cue.RequestedTimeSkip.Connect(()=>cueSkips++);cueRoot.querySelector('.Interlude').click();check(cueSkips===0,'static cue retains legacy non-seeking behavior');
      const visuals=new Map(controllers.map((v,i)=>['v'+i,v]));visuals.set('cue',cue);
      const intervals=[{id:'cue',start:0,end:.75},...controllers.flatMap((_,i)=>[{id:'v'+i,start:1,end:4},{id:'s'+i,start:3,end:4}])];
      const owners=new Map(intervals.map(row=>[row.id,row.id.startsWith('s')?'v'+row.id.slice(1):row.id]));
      const scheduler=new RenderScheduler(visuals,intervals,owners,counters);
      for(const t of [-1,0,.1,.5,.75,.8,1,1.1,2,2.5,3,3.1,4,4.1,4.1])scheduler.update(t,.1);
      check(counters.springsAllocated===0&&counters.springUpdates===0&&counters.effectWrites===0&&counters.continuousUpdates===0,'Minimal text plus explicitly static universal cue allocate/update/write zero effects');
      const scroller=new LyricsScroller(scroll,lyrics,[{GroupContainer:group,Vocals:controllers},{GroupContainer:cueRoot,Vocals:[cue]}],true,false,counters);owned.push(scroller);
      scroller.DetermineLyricBlur();check(counters.blurCalculations===0,'Blur Off skips activity/distance loop');
      controllers[0].Animate(1.25,0,true);
      let idle=getComputedStyle(roots[0]);const opacity=idle.opacity;
      controllers[0].Animate(5,0,true);
      check(getComputedStyle(roots[0]).opacity===opacity&&getComputedStyle(roots[0]).transitionDuration==='0s','Highlight Off has uniform opacity and no root transition');
      controllers[0].SetRendering({...minimal,instant:true},5);
      check(roots[0].dataset.jelInstant==='on'&&roots[0].dataset.jelHighlight==='off','Instant can be set independently of Highlight Off');
      for(const root of roots) for(const span of root.querySelectorAll('.Synced'))check(getComputedStyle(span).backgroundImage==='none'&&getComputedStyle(span).textShadow==='none'&&getComputedStyle(span).webkitTextFillColor==='rgb(255, 255, 255)','Highlight/Glow Off render solid glyphs');
      // Mode changes replace only owned content. All roles, click listeners and
      // source identities survive with two backing voices and alternate runs.
      for(const detail of ['line','word','auto','line','word']){
        controllers.forEach((v,i)=>v.SetRendering({...minimal,detail},1.25));
        check(roots.every((root,i)=>group.querySelectorAll('.Vocals')[i]===root&&root.parentElement===group),'stable controller roots across detail switches');
        roots.forEach((root,i)=>{check(root.classList.contains(i?'Background':'Lead')&&!root.classList.contains(i?'Lead':'Background'),'one exact source voice role');root.click()});
      }
      check(clicks===15,'exactly one click signal per retained root');
      controllers.forEach((v,i)=>v.SetProjection(LayoutVoice(doc.groups[0].voices[i]),1.25));
      roots.forEach(root=>root.click());check(clicks===18,'projection retains click ownership');
      const preserved=[...roots[0].querySelectorAll('.Syllable')];
      controllers[0].SetRendering({...minimal,blur:true},1.25);scroller.SetBlurEnabled(true);
      controllers[0].SetBlur(2);
      check(getComputedStyle(roots[0]).filter==='blur(2px)','independent Blur On works on solid Highlight Off text');
      check(preserved.every(node=>node.isConnected),'blur edit does not rebuild text');
      scroller.SetBlurEnabled(false);const blurCalls=counters.blurCalculations;scroller.DetermineLyricBlur();
      check(counters.blurCalculations===blurCalls&&!roots[0].style.getPropertyValue('--text-blur'),'Blur Off clears once and then skips');
      controllers[0].SetRendering({...minimal,detail:'word',glow:true},1.25);
      const beforeUpdates=counters.springUpdates;controllers[0].Animate(1.4,.1);
      check(counters.springUpdates>beforeUpdates&&counters.springsAllocated>0,'independent glow allocates/updates only after enabled');
      controllers[0].SetRendering({...ClassicRendering},1.4);controllers[0].Animate(1.8,1/60);
      check(controllers[0].NeedsFrame(),'changed target creates real settling state');
      const beforeRepeat=counters.springUpdates;let repeats=0;
      while(controllers[0].NeedsFrame()&&repeats++<600)controllers[0].Animate(1.8,1/60);
      check(counters.springUpdates>beforeRepeat&&!controllers[0].NeedsFrame(),'Syllable index continues actual springs at repeated timestamps to sleep');
      controllers[0].SetRendering(minimal,1.4);const disabledUpdates=counters.springUpdates;
      controllers[0].Animate(1.6,.1);check(counters.springUpdates===disabledUpdates,'disabled springs released');
      // Whole-segment starts are inclusive, including the first instant.
      controllers[0].SetRendering({...minimal,highlight:'segment'},1);
      const first=roots[0].querySelector('.Synced');check(first.style.getPropertyValue('--gradient-progress')==='100%','whole segment fully highlights at its exact start');
      // Line Classic keeps legacy CSS scale and no new Y spring; all Off removes it.
      controllers[0].SetRendering({...ClassicRendering,detail:'line'},1.25);
      const line=roots[0].querySelector('.Line');check(getComputedStyle(line).scale==='1.05'&&!line.style.transform,'Classic Line scale and stationary Y baseline');
      controllers[0].SetRendering({...minimal,detail:'line'},1.25);
      check(getComputedStyle(line).scale==='none'&&getComputedStyle(line).transitionDuration==='0s','Line Scale Off removes inherited CSS effect');
      const staticDoc=NormalizeLyrics({Type:'Static',Lines:[{Text:'plain source'}]});const staticCounts=CreateRenderingCounters();
      const staticVocal=new VocalController(group,staticDoc,staticDoc.groups[0].voices[0],{...ClassicRendering},staticCounts);owned.push(staticVocal);
      staticVocal.Animate(5,.1);check(staticCounts.springsAllocated===0&&!staticVocal.RequiresContinuous(),'untimed source plain fallback has no animated state');
      const staticScroller=new LyricsScroller(scroll,lyrics,[{GroupContainer:group,Vocals:[staticVocal]}],false,false,staticCounts);owned.push(staticScroller);
      for(const profile of [{...ClassicRendering,detail:'line'},minimal,{...ClassicRendering,detail:'word'}]){
        staticVocal.SetRendering(profile,5);staticScroller.SetBlurEnabled(profile.blur);staticScroller.DetermineLyricBlur();
      }
      check(staticCounts.springsAllocated===0&&staticCounts.springUpdates===0&&staticCounts.blurCalculations===0&&staticCounts.effectWrites===0,'Static preset/detail edits do not allocate timed effects or derive blur');

      const wrapperDoc=NormalizeLyrics({Type:'Syllable',Source:{HasWordSync:false},StartTime:0,EndTime:4,Content:[{Type:'Vocal',Lead:{StartTime:0,EndTime:4,Syllables:source}}]});
      const wrapperCount=CreateRenderingCounters(),wrapper=new VocalController(group,wrapperDoc,wrapperDoc.groups[0].voices[0],{...ClassicRendering,detail:'auto'},wrapperCount);owned.push(wrapper);
      const wrapperRoot=group.querySelectorAll('.Vocals')[group.querySelectorAll('.Vocals').length-1];
      check(wrapperRoot.querySelector('.Line')&&!wrapperRoot.querySelector('.Syllable,.Letter')&&wrapperCount.springsAllocated===1,'Line-precision Syllable wrapper ignores saved Auto/word-only effects');
      wrapper.SetRendering({...ClassicRendering,detail:'word'},1.25);check(wrapperRoot.querySelector('.Line')&&!wrapperRoot.querySelector('.Letter'),'explicit saved Word never fabricates Line-source detail');
      // Hidden eligibility removes margins/blur slots and preserves manual grace
      // even after physical scrolling stops. Only this owned scroller is probed.
      cueRoot.style.marginTop='20px';cueRoot.style.marginBottom='30px';cue.SetSettings({threshold:2,motion:true},.5);
      check(cue.RequiresContinuous()&&cueRoot.querySelectorAll('.InterludeDot').length===3&&counters.springsAllocated>0,'eligible animated cue allocates real springs');
      scroller.AutoScrollBlocked=true;scroller.Scroller.isScrolling=false;
      let scrollWrites=0;const oldScrollTo=scroller.ScrollTo,oldElementScroll=scroller.ScrollerObject.scrollTo;
      // Layout may preserve a browsing reading anchor with an instant write.
      // Follow movement remains forbidden throughout the existing grace.
      let anchorWrites=0;scroller.ScrollTo=()=>scrollWrites++;scroller.ScrollerObject.scrollTo=options=>{check(options.behavior==='instant','browsing anchor correction is instant');anchorWrites++};
      const nativeRAF=globalThis.requestAnimationFrame,nativeCancel=globalThis.cancelAnimationFrame,frames=new Map();let frameId=0;
      globalThis.requestAnimationFrame=fn=>{frames.set(++frameId,fn);return frameId};globalThis.cancelAnimationFrame=id=>frames.delete(id);
      const nativeTimeout=globalThis.setTimeout,nativeClearTimeout=globalThis.clearTimeout,timers=new Map();let timerId=1000000;
      globalThis.setTimeout=(callback,delay)=>{timers.set(++timerId,{callback,delay});return timerId};globalThis.clearTimeout=id=>{if(!timers.delete(id))nativeClearTimeout(id)};
      const originalMove=scroller.MoveToActiveLyrics;let moveCalls=0;scroller.MoveToActiveLyrics=function(...args){moveCalls++;return originalMove.apply(this,args)};
      try{
        // This fixture also owns a Static scroller on the same scroll element.
        // Real deadline subtraction may yield 749.9ms for this scroller and
        // 750ms for the other. Selecting a timer by exact duration could execute
        // the OTHER callback. Reproduce that clock precision deterministically,
        // then select the task actually retained by the scroller under test.
        const nativeNow=performance.now;let nowCalls=0;
        performance.now=()=>[1000,1000.1,1000.2,1000.2][Math.min(nowCalls++,3)];
        try{scroller.AutoScrolling=false;scroller.ScrollerObject.dispatchEvent(new Event('scroll'))}finally{performance.now=nativeNow}
        const graceId=scroller.Maid.Get('WaitForUserToStopScrolling')?.[1],grace=[graceId,timers.get(graceId)];
        check(!!grace[1]&&grace[1].delay>749&&grace[1].delay<750,'actual scroll listener schedules owned remaining750ms grace callback');
        check(graceId!==staticScroller.Maid.Get('WaitForUserToStopScrolling')?.[1],'grace callback belongs to timed scroller rather than other fixture listener');
        // Async annotation layout/typography uses the same grace, and repeated
        // invalidations coalesce both geometry and one distance-blur refresh.
        scroller.SetBlurEnabled(true);const annotationBlurBefore=counters.blurCalculations;
        roots[0].style.minHeight='120px';scroller.RefreshAnnotationLayout();scroller.RefreshAnnotationLayout();
        for(const callback of frames.values())callback();frames.clear();
        check(scrollWrites===0&&scroller.AutoScrollBlocked&&scroller.PreserveManualGrace,'async annotation resize retains full existing grace after physical scrolling stops');
        check(counters.blurCalculations===annotationBlurBefore+1,'annotation invalidations coalesce one blur refresh even if blur remains enabled');
        const fontGeneration=scroller.AnnotationFontGeneration, fontMoves=scrollWrites;
        scroller.AnnotationFontReady();
        for(const callback of frames.values())callback();frames.clear();
        check(scroller.AnnotationFontGeneration===fontGeneration+1&&scrollWrites===fontMoves&&scroller.AutoScrollBlocked&&scroller.PreserveManualGrace,'font fit arrival preserves manual grace after physical scrolling stops');
        scroller.SetBlurEnabled(false);
        const cueBoxBefore=cueRoot.getBoundingClientRect().height, cueStyle=getComputedStyle(cueRoot);
        const cueFlowBefore=cueBoxBefore+parseFloat(cueStyle.marginTop)+parseFloat(cueStyle.marginBottom);
        const lyricHeightBefore=parseFloat(lyrics.style.height);
        check(scroller.GeometryValid&&cueBoxBefore>0,'enabled cue occupies space before measuring its removal');
        cue.SetSettings({threshold:0,motion:true},.5);const afterDisable={updates:counters.springUpdates,writes:counters.effectWrites,allocations:counters.springsAllocated};scroller.RefreshCueLayout();
        cue.Animate(.6,.1);check(!cue.RequiresContinuous()&&!cue.NeedsFrame()&&!cueRoot.querySelector('.InterludeDot')&&counters.springUpdates===afterDisable.updates&&counters.effectWrites===afterDisable.writes&&counters.springsAllocated===afterDisable.allocations,'zero threshold destroys animated cue state and further effect work');
        await Promise.resolve(); // Flush ActivityChanged's queued active reconciliation.
        for(const callback of frames.values())callback();frames.clear();
        const cueBounds=scroller.GroupDimensions[1];
        check(scroller.GeometryValid&&cueRoot.hidden&&getComputedStyle(cueRoot).display==='none'&&cueRoot.getBoundingClientRect().height===0&&cueBounds.Top===cueBounds.Bottom,'disabled cue has no browser box or measured height');
        // The scroller sums integer offsetHeight values. Allow the subpixel
        // difference from the browser rect while checking both margins vanish.
        check(Math.abs(lyricHeightBefore-parseFloat(lyrics.style.height)-cueFlowBefore)<1,'disabled cue removes its box and both margins from lyric flow');
        check(scrollWrites===0&&scroller.AutoScrollBlocked,'hiding active cue preserves manual-scroll grace after physical scroll stops');
        controllers.forEach(v=>v.Animate(-1,0,true)); // Existing timeout lands in silence.
        timers.delete(grace[0]);grace[1].callback();
        check(!scroller.PreserveManualGrace&&scroller.AutoScrollBlocked,'cue guard expires through existing grace timeout even without active voices '+JSON.stringify({preserve:scroller.PreserveManualGrace,blocked:scroller.AutoScrollBlocked,active:scroller.VocalGroups.map(g=>g.Vocals.map(v=>v.IsActive())),delay:grace[1].delay}));
        const movesAfterExpiry=moveCalls;controllers[0].Animate(1.25,0,true);await Promise.resolve();
        check(moveCalls>movesAfterExpiry,'later playback activity reaches normal scrolling policy after grace expiry');
      }finally{globalThis.requestAnimationFrame=nativeRAF;globalThis.cancelAnimationFrame=nativeCancel;globalThis.setTimeout=nativeTimeout;globalThis.clearTimeout=nativeClearTimeout;scroller.MoveToActiveLyrics=originalMove;scroller.ScrollTo=oldScrollTo;scroller.ScrollerObject.scrollTo=oldElementScroll}
      const cueCounts=CreateRenderingCounters(),tinyGroup=document.createElement('button');tinyGroup.className='VocalsGroup';lyrics.append(tinyGroup);
      const tiny=new CueController(tinyGroup,{Type:'Interlude',StartTime:1,EndTime:1.05},{threshold:.1,motion:true},cueCounts,.1);owned.push(tiny);tiny.Animate(1.01,.01,true);
      check(!tinyGroup.hidden&&tinyGroup.querySelectorAll('.StaticCue .InterludeDot').length===3&&!tiny.RequiresContinuous()&&cueCounts.springsAllocated===0,'tiny positive gap remains finite static dots');
      tiny.SetSettings({threshold:100,motion:true},1.01);const beforeDisabled=cueCounts.springUpdates;tiny.Animate(1.02,.01);
      check(tinyGroup.hidden&&!tinyGroup.querySelector('.InterludeDot')&&!tiny.NeedsFrame()&&cueCounts.springUpdates===beforeDisabled,'ineligible gap releases all cue state/work');

      const boundedGroup=document.createElement('button');boundedGroup.className='VocalsGroup';lyrics.append(boundedGroup);
      const boundedCounts=CreateRenderingCounters();
      const bounded=new CueController(boundedGroup,{Type:'Interlude',StartTime:10,EndTime:29.75},{threshold:20,motion:true,lastSeconds:5},boundedCounts,20);owned.push(bounded);
      const interval={id:'bounded',start:bounded.GetDisplayInterval().StartTime,end:bounded.GetDisplayInterval().EndTime};
      const cueTimeline=new RenderScheduler(new Map([['bounded',bounded]]),[interval],new Map([['bounded','bounded']]));
      cueTimeline.update(10,0,true);const initialCueWork=boundedCounts.springUpdates;
      for(const time of [11,14,20,24.749])cueTimeline.update(time,1/60);
      const dots=boundedGroup.querySelector('.Interlude');
      check(interval.start===24.75&&bounded.GetScrollTarget().StartTime===24.75&&getComputedStyle(dots).display==='none'&&boundedCounts.springUpdates===initialCueWork,'real gap qualifies independently and delayed cues have no continuous updates before their displayed window');
      cueTimeline.update(27,0,true);
      check(bounded.IsActive()&&getComputedStyle(dots).display==='grid'&&Number(getComputedStyle(dots).opacity)>.5,'finite cue paints in its window');
      cueTimeline.update(29.75,1/60);
      check(bounded.IsActive()&&Number(getComputedStyle(dots).opacity)===0&&!bounded.NeedsFrame(),'finite cue remains logically inclusive but cannot paint past its early endpoint');
      cueTimeline.update(29.751,.001);
      check(!bounded.IsActive()&&getComputedStyle(dots).display==='none','finite cue exits without a visible spring tail');
      const shortened={threshold:20,motion:true,lastSeconds:.575};
      const allocated=boundedCounts.springsAllocated;
      check(bounded.SetSettings(shortened,29.5)&&!bounded.RequiresContinuous()&&boundedGroup.querySelectorAll('.StaticCue .InterludeDot').length===3&&boundedCounts.springsAllocated===allocated,'fractional windows at the short-duration boundary use static dots');

      const curve=EffectCurve([{Time:0,Value:0},{Time:.5,Value:1},{Time:1,Value:0}]);
      for(const [easing,expected] of [['linear',.25],['ease-in',.0625],['ease-out',.4375],['ease-in-out',.15625]]){
        check(curve(.125,easing)===expected&&curve(-1,easing)===0&&curve(.5,easing)===1&&curve(2,easing)===0,easing+' curve preserves its keyframes and clamps its ends');
        check(curve(.25,easing)>curve(.125,easing)&&curve(.75,easing)<curve(.625,easing),easing+' curve is monotone between keyframes');
      }
      const thaiPart={StartTime:1,EndTime:2.5,Syllables:[{Text:'กิ',StartTime:1,EndTime:2,IsPartOfWord:false},{Text:'ดี',StartTime:2,EndTime:2.5,IsPartOfWord:false}]};
      const thaiDoc=NormalizeLyrics({Type:'Syllable',StartTime:1,EndTime:2.5,Content:[{Type:'Vocal',Lead:thaiPart}]});
      const animationCounts=CreateRenderingCounters(),direct={...ClassicRendering,animationEasing:'linear',animationResponse:'direct'};
      const thai=new VocalController(group,thaiDoc,thaiDoc.groups[0].voices[0],direct,animationCounts);owned.push(thai);
      thai.Animate(1.075,0,true);
      const segment=thai.root.querySelector('.SegmentEmphasis'), highlight=segment?.style.getPropertyValue('--gradient-progress');
      const close=(actual,expected)=>Math.abs(parseFloat(actual)-expected)<1e-8;
      check(segment?.querySelector('.SourcePaint').textContent==='กิ'&&!segment.querySelector('.Letter'),'Thai emphasis keeps the whole shaping-safe source painter');
      check(close(segment.style.getPropertyValue('--text-shadow-opacity'),50)&&animationCounts.springsAllocated===0&&animationCounts.springUpdates===0&&thai.RequiresContinuous()&&!thai.NeedsFrame(),'Direct linear samples the emphasis envelope with zero springs or settling');
      thai.SetRendering({...direct,animationEasing:'ease-in'},1.075);
      check(close(segment.style.getPropertyValue('--text-shadow-opacity'),25)&&segment.style.getPropertyValue('--gradient-progress')===highlight,'easing changes glow without retiming highlight or replacing the segment');
      const springProfile={...direct,animationEasing:'ease-in',animationResponse:'slow'};
      thai.SetRendering(springProfile,1.075);
      const glow=thai.child.Syllables[0].LiveText.Springs.Glow;
      check(glow.Frequency===.5&&close(glow.Position,.25),'Slow seeds its spring from the Direct painted position');
      thai.Animate(1.2,1/60);
      const position=glow.Position,velocity=glow.Velocity;
      thai.SetRendering({...springProfile,animationResponse:'fast'},1.2);
      check(glow===thai.child.Syllables[0].LiveText.Springs.Glow&&glow.Frequency===2&&glow.Position===position&&glow.Velocity===velocity,'Fast reuses moving springs and retains position/velocity');
      thai.SetRendering({...direct,detail:'line',animationResponse:'slow'},.5);
      const cssLine=thai.root.querySelector('.Line');
      check(getComputedStyle(cssLine).transitionDuration==='0.2s'&&getComputedStyle(cssLine).transitionTimingFunction==='linear','whole-line scale resolves the selected CSS response and easing');
      check(getComputedStyle(cssLine).scale==='none','whole-line transition begins from an inactive style');
      thai.Animate(1.2,0,true);
      check(getComputedStyle(cssLine).scale!=='1.05'&&cssLine.getAnimations().some(animation=>animation.transitionProperty==='scale'),'whole-line Slow starts a real in-flight scale transition');
      thai.SetRendering({...direct,detail:'line'},1.2);
      const directLine=getComputedStyle(cssLine);
      check(directLine.transitionDuration==='0s'&&directLine.scale==='1.05'&&!cssLine.getAnimations().some(animation=>animation.transitionProperty==='scale')&&!thai.child.GlowSpring,'whole-line Direct cancels the in-flight transition and releases its glow spring');

      const instantGroup=document.createElement('div');instantGroup.className='VocalsGroup';lyrics.append(instantGroup);
      const instantDoc=NormalizeLyrics({Type:'Line',StartTime:1,EndTime:5,Content:[{Type:'Vocal',Text:'猫',StartTime:1,EndTime:5}]});
      const voice=instantDoc.groups[0].voices[0];
      const vocal=new VocalController(instantGroup,instantDoc,voice,ClassicRendering);owned.push(vocal);
      const readings=AlignJapanese(voice,[{surface_form:'猫',reading:'ネコ'}],'romaji',(_,form)=>form==='kana'?'ねこ':'neko');
      const inherited=NormalizeAnnotations({secondary:'romaji',ruby:true});
      vocal.SetAnnotations(inherited,readings,readings,2);
      const primary=instantGroup.querySelector('.RubyPrimary');
      const readingRoots=[instantGroup.querySelector('.SecondaryText'),instantGroup.querySelector('.RubyReading')];
      const checkFade=(root,instant)=>{
        const style=getComputedStyle(root);
        check(root.dataset.jelInstant===(instant?'on':'off')&&style.transitionProperty===(instant?'none':'opacity')&&style.transitionDuration===(instant?'0s':'0.25s'),'vocal fade matches its profile');
      };
      const lineNodes=[primary,...readingRoots].map(root=>root.querySelector('.Line'));
      [primary,...readingRoots].forEach(root=>checkFade(root,false));
      vocal.SetRendering({...ClassicRendering,instant:true},2);
      [primary,...readingRoots].forEach(root=>checkFade(root,true));
      const separate=structuredClone(inherited);
      separate.cases.Line={inherit:false,effects:{...ClassicRendering,instant:true}};
      vocal.SetAnnotations(separate,readings,readings,2);
      vocal.SetRendering(ClassicRendering,2);
      checkFade(primary,false);readingRoots.forEach(root=>checkFade(root,true));
      const faded=structuredClone(separate);faded.cases.Line.effects.instant=false;
      vocal.SetAnnotations(faded,readings,readings,2);
      readingRoots.forEach(root=>checkFade(root,false));
      check(lineNodes.every(node=>node?.isConnected)&&getComputedStyle(lineNodes[0]).transitionProperty==='scale','live Instant edits retain mounted text and line scale transitions');

      const oldRoot=roots[0];controllers[0].Destroy();oldRoot.click();check(clicks===18&&!oldRoot.isConnected,'Destroy removes root/listener');
      document.body.textContent='RENDERING_PASS';
    }catch(error){document.body.textContent='RENDERING_FAIL: '+error.message}
    finally{for(const object of owned)object.Destroy()}
  })();`;
  const directory=path.resolve(await mkdtemp(path.join(tmpdir(),'jel-render-')));
  try{
    const file=path.join(directory,'fixture.html');
    await writeFile(file,`<!doctype html><meta charset="utf-8"><body><style>${css}.shell{width:320px;container-type:inline-size}.Lyrics{width:320px;height:600px;--minimum-lyrics-size:24px;--maximum-lyrics-size:24px}.LyricsScrollContainer{width:320px;height:500px}</style><script>${script.replaceAll('</script','<\\/script')}</script>`);
    const browser=spawnSync(chrome,['--headless=new','--disable-gpu','--disable-background-networking','--no-first-run','--no-default-browser-check','--user-data-dir='+path.join(directory,'profile'),'--dump-dom',pathToFileURL(file).href],{encoding:'utf8',timeout:30000,maxBuffer:2_000_000,windowsHide:true});
    assert.equal(browser.error,undefined,browser.error?.message);assert.equal(browser.status,0,browser.stderr);
    assert.match(browser.stdout,/RENDERING_PASS/,browser.stdout);assert.doesNotMatch(browser.stdout,/RENDERING_FAIL/);
  }finally{
    assert.ok(directory.startsWith(path.resolve(tmpdir())+path.sep)&&path.basename(directory).startsWith('jel-render-'));
    await rm(directory,{recursive:true,force:true,maxRetries:3});
  }
});
