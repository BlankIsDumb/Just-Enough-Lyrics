import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {build} from 'esbuild';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {chrome} from './chrome-path.mjs';
import {buildVocalFixture} from './renderer-fixture.mjs';
import {runFocusedFixture} from './chromium-focus-harness.mjs';

const result = await build({entryPoints:['Extension/Source/SongOffsets.ts'],bundle:true,write:false,format:'esm'});
const {CreateSongOffsets,StepSongOffset,ParseSongOffset,FormatSongOffset} = await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'));
const key='JustEnoughLyrics/SongOffsets',song='spotify:track:fixture1',other='spotify:track:fixture2';
const memory=initial=>{
  const data=new Map(initial===undefined?[]:[[key,typeof initial==='string'?initial:JSON.stringify(initial)]]);
  const storage={data,writes:0,fail:false,getItem:name=>data.get(name)??null,
    setItem(name,value){if(this.fail)throw Error('quota');this.writes++;data.set(name,value)},
    removeItem(name){if(this.fail)throw Error('blocked');this.writes++;data.delete(name)},
    saved:()=>JSON.parse(data.get(key))};
  return storage;
};

test('song offsets round trip per URI and provider, and zero removes provider then song',()=>{
  const storage=memory(),offsets=CreateSongOffsets(storage),local='spotify:local:art%2Fist:al+bum:\u66f2 100%:180';
  assert.equal(offsets.get(song,'Spicy'),0);
  offsets.set(song,'Spicy',.2);offsets.set(song,'Musixmatch',-4.069);offsets.set(local,'LRCLIB',1);
  assert.deepEqual(storage.saved(),{version:1,songs:{[song]:{Spicy:.2,Musixmatch:-4.069},[local]:{LRCLIB:1}}});
  const reopened=CreateSongOffsets(storage);
  assert.deepEqual([reopened.get(song,'Spicy'),reopened.get(song,'Musixmatch'),reopened.get(local,'LRCLIB'),reopened.get(song,'LRCLIB'),reopened.get(other,'Spicy')],[.2,-4.069,1,0,0]);
  assert.equal(reopened.count(),2);
  assert.deepEqual([reopened.get(undefined,'Spicy'),reopened.get(song,undefined)],[0,0]);
  reopened.set(song,'Spicy',0);assert.deepEqual(storage.saved().songs[song],{Musixmatch:-4.069});assert.equal(reopened.count(),2);
  reopened.set(song,'Musixmatch',0);assert.deepEqual(storage.saved().songs,{[local]:{LRCLIB:1}});assert.equal(reopened.count(),1);
});

test('song offsets round, limit, reject bad input and skip unchanged writes',()=>{
  const storage=memory(),offsets=CreateSongOffsets(storage);let events=0;const stop=offsets.subscribe(()=>events++);
  offsets.set(song,'Spicy',1.23456);assert.equal(offsets.get(song,'Spicy'),1.235);
  offsets.set(song,'Spicy',99);assert.equal(offsets.get(song,'Spicy'),30);
  offsets.set(song,'Spicy',-99);assert.equal(offsets.get(song,'Spicy'),-30);
  assert.equal(events,3);assert.equal(storage.writes,3);
  offsets.set(song,'Spicy',-30);offsets.set(song,'Spicy',-31);offsets.set(other,'Spicy',0);offsets.set(other,'Spicy',-.0001);
  assert.equal(events,3);assert.equal(storage.writes,3);
  for(const args of [['','Spicy',1],[undefined,'Spicy',1],[song,'',1],[song,undefined,1],[song,'Spicy',NaN],[song,'Spicy',Infinity]])assert.throws(()=>offsets.set(...args));
  stop();offsets.set(song,'Spicy',1);assert.equal(events,3);assert.equal(offsets.count(),1);
});

test('song offsets keep valid saved entries, ignore malformed data and handle prototype keys',()=>{
  const offsets=CreateSongOffsets(memory(`{"version":1,"songs":{"${song}":{"Spicy":1,"A":"2","B":0,"C":30.5,"D":null,"E":1e999,"LRCLIB":-30},"${other}":{"Spicy":0},"list":[1],"__proto__":{"Spicy":2}}}`));
  assert.deepEqual(['Spicy','A','B','C','D','E','LRCLIB'].map(name=>offsets.get(song,name)),[1,0,0,0,0,0,-30]);
  assert.equal(offsets.count(),2);assert.equal(offsets.get('__proto__','Spicy'),2);assert.equal({}.Spicy,undefined);
  const storage=memory(),unsafe=CreateSongOffsets(storage);
  unsafe.set('__proto__','__proto__',3);unsafe.set('constructor','toString',4);
  const reopened=CreateSongOffsets(storage);
  assert.equal(reopened.get('__proto__','__proto__'),3);assert.equal(reopened.get('constructor','toString'),4);assert.equal(reopened.get('toString','constructor'),0);
  for(const bad of ['{broken','null','[]','3','{}','{"version":1}','{"version":1,"songs":[]}','{"version":1,"songs":"x"}']) {
    const store=memory(bad),empty=CreateSongOffsets(store);
    assert.equal(empty.count(),0,bad);assert.equal(empty.isReadOnly(),false,bad);
    empty.set(song,'Spicy',1);assert.equal(CreateSongOffsets(store).get(song,'Spicy'),1,bad);
  }
});

test('a newer song offset version is read-only and stays byte-identical',()=>{
  const bytes=`{"version": 2, "songs":{"${song}":{"Spicy":1}}}`,storage=memory(bytes),offsets=CreateSongOffsets(storage);
  assert.equal(offsets.isReadOnly(),true);assert.equal(offsets.get(song,'Spicy'),0);assert.equal(offsets.count(),0);
  assert.throws(()=>offsets.set(song,'Spicy',2),/newer version/);assert.throws(()=>offsets.clear(),/newer version/);
  assert.equal(storage.data.get(key),bytes);assert.equal(storage.writes,0);
});

test('failed song offset writes keep memory and listeners; clear notifies once',()=>{
  const storage=memory(),offsets=CreateSongOffsets(storage);offsets.set(song,'Spicy',1);offsets.set(other,'Spicy',2);
  let events=0;offsets.subscribe(()=>events++);const bytes=storage.data.get(key);
  storage.fail=true;
  assert.throws(()=>offsets.set(song,'Spicy',5),/quota/);assert.throws(()=>offsets.set(song,'Spicy',0),/quota/);assert.throws(()=>offsets.clear(),/blocked/);
  assert.equal(offsets.get(song,'Spicy'),1);assert.equal(offsets.count(),2);assert.equal(events,0);assert.equal(storage.data.get(key),bytes);
  storage.fail=false;offsets.clear();
  assert.equal(events,1);assert.equal(offsets.count(),0);assert.equal(storage.data.has(key),false);
  const writes=storage.writes;offsets.clear();assert.equal(events,1);assert.equal(storage.writes,writes);
});

test('song offset helpers step, parse and format without losing milliseconds',()=>{
  assert.equal(StepSongOffset(4.069,.1),4.169);assert.equal(StepSongOffset(4.069,-1),3.069);
  let value=0;for(let i=0;i<10;i++)value=StepSongOffset(value,.1);assert.equal(value,1);
  assert.ok(Object.is(StepSongOffset(.1,-.1),0));
  assert.equal(StepSongOffset(29.95,.1),30);assert.equal(StepSongOffset(-29.5,-1),-30);
  for(const [text,expected] of [['4',4],['4.',4],['.5',.5],['4.069',4.069],['+4',4],['-4',-4],['\u22124.5',-4.5],['-.5',-.5],[' 0.2 s ',.2],['0.2s',.2],['4.0694',4.069],['30',30],['-30',-30],['007',7],['0',0],['-0',0],['\u22120.0',0]])
    assert.ok(Object.is(ParseSongOffset(text),expected),text);
  for(const text of ['','  ','s','.','+','-','--1','+-1','1e1','1,5','1.2.3','0x1','abc','1 2','1 ss','1ms','NaN','Infinity','30.001','-30.0001','31','9'.repeat(400)])
    assert.equal(ParseSongOffset(text),undefined,text);
  assert.deepEqual([0,-0,.2,-.2,4.069,-30,1.5000000001,-.0001].map(FormatSongOffset),['0','0','+0.2','\u22120.2','+4.069','\u221230','+1.5','0']);
  for(const number of [0,.001,-.001,.2,-4.069,30,-30,12.34])assert.equal(ParseSongOffset(FormatSongOffset(number)),number);
});

test('the real renderer adds the song offset of its own lyrics to display, seeks and revealed cards', {skip:!chrome},async()=>{
  const {code,css}=await buildVocalFixture(undefined,true,false,true,true);
  const script=`(async()=>{try{${code}
    const {LyricsRenderer,TimingSettings,SongOffsets}=fixtureModule;
    const check=(ok,message)=>{if(!ok)throw Error(message)};
    const frame=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    localStorage.clear();
    let time=20.5;const consumers=new Set(),seeks=[];
    const clock={now:()=>time,duration:()=>200,seek:t=>{seeks.push(t);time=t;for(const consume of consumers)consume(0,true)},subscribe:consume=>{consumers.add(consume);return()=>consumers.delete(consume)}};
    const lyrics=(uri,provider)=>({Type:'Line',NaturalAlignment:'Left',StartTime:0,EndTime:60,Source:{Provider:provider,...(uri?{SongUri:uri}:{})},Content:Array.from({length:60},(_,n)=>({Type:'Vocal',Text:'Line '+n,StartTime:n,EndTime:n+1,OppositeAligned:false}))});
    const mounted=[],mount=(uri,provider,view)=>{
      const host=document.createElement('div');host.className='ContentContainer';document.body.append(host);
      const renderer=new LyricsRenderer(host,lyrics(uri,provider),false,view,clock);
      const groups=()=>[...host.querySelectorAll('.VocalsGroup')];
      // Lines outside the context range are parked and may keep an old state.
      const item={renderer,groups,active:()=>groups().flatMap((group,index)=>group.querySelector('.Active')&&!group.classList.contains('ContextExcluded')?[index]:[]).join()};mounted.push(item);return item;
    };
    const full=mount('song:a','Spicy','FullLyrics'),card=mount('song:a','Spicy','NowPlaying'),provider=mount('song:a','LRCLIB','FullLyrics'),song=mount('song:b','Spicy','FullLyrics'),old=mount(undefined,'Spicy','FullLyrics');
    await frame();
    const state=()=>[full,card,provider,song,old].map(item=>item.active()).join('|');
    const expect=(value,message)=>check(state()===value,message+': '+state());
    expect('20|20|20|20|20','no offset');
    // The clock never ticks here, as while paused.
    SongOffsets.set('song:a','Spicy',5);expect('15|15|20|20|20','song offset moves only its song and provider at once');
    TimingSettings.save({Shared:2,NowPlaying:1,FullLyrics:-3});expect('16|12|21|21|21','song, shared and view offsets add up');
    full.groups()[30].querySelector('.Vocals').click();check(seeks.at(-1)===34,'fullscreen seek uses all three '+seeks.at(-1));
    card.groups()[30].querySelector('.Vocals').click();check(seeks.at(-1)===38,'card seek uses all three '+seeks.at(-1));
    old.groups()[30].querySelector('.Vocals').click();check(seeks.at(-1)===29,'lyrics without a URI keep the old sum '+seeks.at(-1));
    TimingSettings.save({Shared:0,NowPlaying:0,FullLyrics:0});await frame();time=20.5;for(const consume of consumers)consume(0,true);
    expect('15|15|20|20|20','back to the song offset');
    card.renderer.SetOnScreen(false);SongOffsets.set('song:a','Spicy',10);
    check(full.active()==='10'&&card.active()==='15','an off-screen card waits');
    card.renderer.SetOnScreen(true);check(card.active()==='10','a revealed card shows the new offset '+card.active());
    const late=mount('song:a','Spicy','FullLyrics');await frame();check(late.active()==='10','a new renderer starts with the saved offset');
    SongOffsets.clear();expect('20|20|20|20|20','clear returns to no offset');
    for(const item of mounted)item.renderer.Destroy();
    check(consumers.size===0,'clock released');
    // A leftover subscription would read the clock again.
    let reads=0;clock.now=()=>{reads++;return time};SongOffsets.set('song:a','Spicy',3);check(reads===0,'no song subscription after destroy');
    jelTestComplete('SONG_OFFSET_PASS');
  }catch(error){jelTestComplete('SONG_OFFSET_FAIL '+error.stack)}})();`;
  const directory=path.resolve(await mkdtemp(path.join(tmpdir(),'jel-song-offset-')));
  try{
    const file=path.join(directory,'fixture.html');
    await writeFile(file,`<!doctype html><meta charset="utf-8"><body><style>*{box-sizing:border-box}${css}body{margin:0;font-family:sans-serif}.ContentContainer{width:420px;height:300px;container-type:size}</style><script>${script.replaceAll('</script','<\\/script')}</script>`);
    assert.equal(await runFocusedFixture(chrome,file,path.join(directory,'profile')),'SONG_OFFSET_PASS');
  }finally{
    assert.ok(directory.startsWith(path.resolve(tmpdir())+path.sep)&&path.basename(directory).startsWith('jel-song-offset-'));
    await rm(directory,{recursive:true,force:true,maxRetries:3});
  }
});
