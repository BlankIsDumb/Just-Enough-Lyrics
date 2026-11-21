import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {chrome} from './chrome-path.mjs';
import {buildVocalFixture} from './renderer-fixture.mjs';
import {runFocusedFixture} from './chromium-focus-harness.mjs';

test('attached ruby reserves only annotated interior rows of canonical Words and emphasized syllables', {skip:!chrome},async()=>{
  const {code,css}=await buildVocalFixture(undefined,false,false,true);
  const script=`(async()=>{${code}
    const {VocalController,NormalizeLyrics,NormalizeAnnotations,LayoutVoice,BuildVoiceText,ClassicRendering,ApplyTextPreset,ApplyLayoutStyle,ClassicLayout}=fixtureModule;
    const check=(ok,message)=>{if(!ok)throw Error(message)};
    const phrase='今日は新しい本を図書館で読みました';
    const readings={今日:'きょう',新:'あたら',本:'ほん',図書館:'としょかん',読:'よ',閉:'と'};
    const segmenter=new Intl.Segmenter('ja',{granularity:'grapheme'});
    const glyphs=(root,frame)=>{
      const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT),glyphs=[];
      let node,offset=0;
      while((node=walker.nextNode())){
        for(const {segment,index} of segmenter.segment(node.data)){
          const range=document.createRange();range.setStart(node,index);range.setEnd(node,index+segment.length);
          const rect=range.getBoundingClientRect(),parent=node.parentElement;
          if(rect.width&&rect.height)glyphs.push({offset:offset+index,node,parent,rect,top:frame?frame(rect,parent).top:rect.top});
        }
        offset+=node.length;
      }
      const rows=[];
      for(const glyph of [...glyphs].sort((a,b)=>a.top-b.top)){
        let row=rows.findIndex(top=>Math.abs(top-glyph.top)<2);
        if(row<0){row=rows.length;rows.push(glyph.top)}
        glyph.row=row;
      }
      return {glyphs,rows};
    };
    const clear=(root)=>!root.querySelector('.RubyLineSpacer')&&[...root.querySelectorAll('.Word,.Syllable,.Letter')].every(node=>!node.style.marginBlockStart);
    const spanRectsOverlap=(a,b)=>Math.min(a.right,b.right)-Math.max(a.left,b.left)>.5&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>.5;
    const run=({name,parts,ends=[],wordCount=ends.length+1,width=220,align='start',opposite=false,minimal=false,emphasis=false,painter=false,sparse=false,lifecycle=false,hiddenChild=false})=>{
      const shell=document.createElement('div');shell.className='shell';shell.style.width=width+'px';document.body.append(shell);
      const root=document.createElement('div');root.className='Lyrics NaturallyAligned'+(align==='end'?'Right':'Left');shell.append(root);
      const group=document.createElement('button');group.className='VocalsGroup'+(opposite?' AlignedOpposite':'');root.append(group);
      const partsWithTiming=parts.map((Text,index)=>({Text,StartTime:1+2*index,EndTime:1+2*index+(emphasis&&index===0?1.6:.5),IsPartOfWord:index<parts.length-1&&!ends.includes(index)}));
      const part={StartTime:1,EndTime:partsWithTiming.at(-1).EndTime,Syllables:partsWithTiming};
      const doc=NormalizeLyrics({Type:'Syllable',Source:{HasWordSync:true},StartTime:part.StartTime,EndTime:part.EndTime,Content:[{Type:'Vocal',Lead:part}]}),voice=doc.groups[0].voices[0];
      const profile=minimal?ApplyTextPreset({...ClassicRendering,detail:'word'},'minimal'):{...ClassicRendering,detail:'word',blur:false};
      const v=new VocalController(group,doc,voice,profile),source=v.root;
      if(align==='center')source.style.justifyContent='center';
      const annotations=NormalizeAnnotations({alignment:align});
      const fit=font=>{v.PrepareSourceWrapping()?.();v.MeasureAnnotations(font)};
      const marginInside=()=>[...source.querySelectorAll('.Word > .Syllable,.Syllable.Emphasis > .Letter')].some(node=>node.style.marginBlockStart);
      try{
        const word=source.querySelector('.Word'),hidden=hiddenChild?document.createElement('span'):undefined;
        if(hidden){hidden.hidden=true;word.prepend(hidden)}
        fit();
        check(parseFloat(getComputedStyle(source).fontSize)===24,name+' uses the intended source font size');
        check(source.querySelectorAll('.Word').length===wordCount,name+' provider Word count');
        if(emphasis)check(source.querySelectorAll('.Syllable.Emphasis > .Letter').length===parts[0].length,name+' real emphasized letters');
        if(painter)check(source.querySelector('.Word .WrappedPainter'),name+' wrapped painter inside Word');
        else check(!source.querySelector('.WrappedPainter'),name+' wraps flex items without a text painter');
        const natural=glyphs(source),raw=parts.join(''),mapped=BuildVoiceText(voice);
        check(natural.rows.length>=(sparse?3:2),name+' wraps before ruby is mounted');
        const offsets=mapped.ranges.flatMap(({start,end})=>Array.from({length:end-start},(_,index)=>start+index));
        const candidates=natural.glyphs.flatMap(glyph=>Object.entries(readings).filter(([text])=>raw.startsWith(text,glyph.offset)).map(([text,reading])=>({glyph,text:reading,start:offsets[glyph.offset],end:offsets[glyph.offset+text.length-1]+1})));
        const interior=candidates.filter(({glyph})=>{
          const container=glyph.parent.closest(emphasis?'.Emphasis':'.Word');
          return container&&natural.glyphs.some(other=>other.row<glyph.row&&container.contains(other.parent));
        });
        check(interior.length>0,name+' has a reading anchor on an interior row');
        const selected=sparse?[interior.find(({glyph})=>glyph.row>=2&&glyph.row<natural.rows.length-1)]:candidates;
        check(selected.every(Boolean),name+' has both annotated and unannotated interior rows');
        const runs=[{...LayoutVoice(voice)[0],AnnotationDerived:true,Readings:selected.map(({text,start,end})=>({text,start,end}))}];
        const originalTop=group.getBoundingClientRect().top;
        v.SetAnnotations(annotations,undefined,runs,0);
        if(!minimal){
          v.Animate(1.25,1/60,true);
          check([...source.querySelectorAll('.Syllable,.Letter')].some(item=>item.style.scale&&item.style.transform),name+' measures moving Classic source owners');
        }
        fit();
        const verify=label=>{
          const actual=glyphs(source,v.ruby.sourceFrame(1));
          check(actual.rows.length>=2&&v.ruby.entries.some(entry=>actual.glyphs.find(glyph=>glyph.offset===offsets.indexOf(entry.start))?.row>0),label+' still anchors an interior row');
          check(v.ruby.entries.length===selected.length,label+' keeps all selected readings');
          v.ruby.entries.forEach(entry=>{
            const anchor=actual.glyphs.find(glyph=>glyph.offset===offsets.indexOf(entry.start));
            check(anchor&&!entry.host.hidden,label+' has a visible reading at '+entry.start);
            const rect=entry.host.getBoundingClientRect();
            for(const other of actual.glyphs)if(other.row!==anchor.row){
              check(!spanRectsOverlap(rect,other.rect),label+' reading '+entry.start+' crosses another row '+other.row);
            }
          });
          return actual;
        };
        const actual=verify(name);
        check(marginInside(),name+' writes an interior flex-row band');
        if(hidden)check(v.ruby.reserved.has(word)&&parseFloat(word.style.marginBlockStart)>0&&!hidden.style.marginBlockStart,name+' hidden child leaves the first reading on the outer Word margin');
        if(painter)check(source.querySelector('.Word .WrappedPainter > .RubyLineSpacer:not([hidden])'),name+' preserves the interior painter exclusion');
        if(sparse){
          const annotatedRow=selected[0].glyph.row,groupTop=group.getBoundingClientRect().top;
          check(annotatedRow>=2&&!source.firstElementChild.style.marginBlockStart,name+' leaves the first two rows unannotated');
          for(let row=0;row<annotatedRow;row++)check(Math.abs(actual.rows[row]-groupTop-(natural.rows[row]-originalTop))<1,name+' unannotated row '+row+' keeps its original position and spacing');
          check(actual.rows.length===natural.rows.length,name+' clearance does not change wrapping');
          for(let row=annotatedRow+1;row<actual.rows.length;row++)check(Math.abs((actual.rows[row]-actual.rows[row-1])-(natural.rows[row]-natural.rows[row-1]))<1,name+' unannotated row '+row+' has no extra band');
        }
        if(lifecycle){
          const originalNodes=actual.glyphs.map(glyph=>glyph.node),child=v.child;
          shell.style.width='4000px';fit();
          check(glyphs(source,v.ruby.sourceFrame(1)).rows.length===1&&!marginInside()&&!source.querySelector('.RubyLineSpacer'),name+' widening removes interior space in one pass');
          shell.style.width=width+'px';fit();verify(name+' narrowed again');
          ApplyLayoutStyle(root,{...ClassicLayout,primaryRatio:1.25},'sans-serif');fit(1);verify(name+' after font change');
          check(glyphs(source).glyphs.every(({node},index)=>node===originalNodes[index])&&v.child===child,name+' keeps original text nodes and animation owner');
          v.ruby.InvalidateLayout(true);check(clear(source),name+' source invalidation releases reservations');
          fit(1);verify(name+' after source invalidation');
          v.SetAnnotations(annotations,undefined,undefined,0);
          check(clear(source)&&source===v.root&&!root.querySelector('.RubyAnnotation'),name+' readings Off clears margins and spacers');
          v.SetAnnotations(annotations,undefined,runs,0);fit(1);verify(name+' after readings On');
        }
        const layer=v.ruby,reserved=[...source.querySelectorAll('.Word,.Syllable,.Letter')].filter(node=>node.style.marginBlockStart),spacers=[...source.querySelectorAll('.RubyLineSpacer')];
        v.Destroy();
        check(clear(source)&&reserved.every(node=>!node.style.marginBlockStart)&&spacers.every(node=>!node.parentNode)&&!layer.Element.isConnected,name+' Destroy releases layout even on retained source nodes');
      }finally{shell.remove()}
    };
    try{
      await document.fonts.ready;
      run({name:'single Word, untouched leading',parts:[...phrase.repeat(3)],minimal:true,sparse:true,lifecycle:true});
      run({name:'single Word, moving Classic left with a hidden child',parts:[...phrase.repeat(2)],hiddenChild:true});
      run({name:'single Word, moving Classic right',parts:[...phrase.repeat(2)],align:'end'});
      run({name:'page-sized centered group with multiple Words',parts:[...'朝に'+phrase.repeat(3)+'帰る'],ends:[1,1+phrase.length*3],width:440,align:'center',minimal:true});
      run({name:'opposite-aligned fullscreen-sized group',parts:[...phrase.repeat(4)],width:620,align:'end',opposite:true});
      const emphasizedParts=['今朝は図書館で本を読む','よ'];
      run({name:'standalone emphasized syllable wraps between letters',parts:emphasizedParts,ends:[0],wordCount:0,width:140,emphasis:true});
      run({name:'emphasized syllable inside a Word wraps between letters',parts:emphasizedParts,width:140,emphasis:true});
      run({name:'text painter and flex rows coexist',parts:['朝',phrase.repeat(2),'本','を','閉','じ','る'],painter:true,minimal:true});
      jelTestComplete('RUBY_WRAPPED_WORD_PASS');
    }catch(error){jelTestComplete('RUBY_WRAPPED_WORD_FAIL: '+error.stack)}
  })();`;
  const directory=path.resolve(await mkdtemp(path.join(tmpdir(),'jel-ruby-wrapped-word-')));
  try{
    const file=path.join(directory,'fixture.html');
    await writeFile(file,`<!doctype html><meta charset="utf-8"><body><style>*{box-sizing:border-box}${css}body{margin:0;font-family:sans-serif}.shell{container-type:inline-size}.Lyrics{width:100%;height:3000px;--minimum-lyrics-size:24px;--maximum-lyrics-size:24px}.Vocals{transition:none!important}</style><script>${script.replaceAll('</script','<\\/script')}</script>`);
    assert.equal(await runFocusedFixture(chrome,file,path.join(directory,'profile')),'RUBY_WRAPPED_WORD_PASS');
  }finally{
    assert.ok(directory.startsWith(path.resolve(tmpdir())+path.sep)&&path.basename(directory).startsWith('jel-ruby-wrapped-word-'));
    await rm(directory,{recursive:true,force:true,maxRetries:3});
  }
});
