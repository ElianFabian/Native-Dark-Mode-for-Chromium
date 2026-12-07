import assert from 'node:assert/strict';

function installSvgProbe() {
  const jobs = [];
  const crops = new WeakMap();
  const targets = new Map();
  function start(kind) {
    const job = {kind, times:{start:performance.now()}};
    jobs.push(job);
    return job;
  }
  function point(job, phase, details) {
    if (!job) return;
    job.times[phase] = performance.now();
    if (details) Object.assign(job,details);
  }
  return {
    start, point, crops,
    expect(element, kind) {
      if (!targets.has(element)) targets.set(element,start(kind));
    },
    applied(element) {
      const job = targets.get(element);
      if (job && job.times.applied === undefined) point(job,'applied');
    },
    read:()=>jobs
  };
}

function installSpriteSerializer() {
  const cached = new WeakMap();
  const serializer = new XMLSerializer();
  return function serialize(image, width, height, viewBox) {
    let entry = cached.get(image);
    if (entry === undefined) {
      const root = image.svg.cloneNode(false);
      const empty = serializer.serializeToString(root);
      const source = serializer.serializeToString(image.svg);
      const prefix = empty.endsWith('/>') ? empty.slice(0,-2)+'>' : '';
      // Reusing the descendants requires the same namespace context as the
      // original serialization. Leave unsupported root forms on the old path.
      entry = prefix && source.startsWith(prefix) ? {root, tail:source.slice(prefix.length)} : null;
      cached.set(image,entry);
    }
    if (!entry) return null;
    entry.root.setAttribute('width',width);
    entry.root.setAttribute('height',height);
    entry.root.setAttribute('viewBox',viewBox);
    entry.root.setAttribute('preserveAspectRatio','none');
    const empty = serializer.serializeToString(entry.root);
    return empty.endsWith('/>') ? empty.slice(0,-2)+'>'+entry.tail : null;
  };
}

export function instrumentSvgResources(source, {literalBlack = false, spriteSerialization = 'stock'} = {}) {
  function replace(from, to) {
    assert.equal(source.split(from).length,2,from);
    source = source.replace(from,()=>to);
  }
  function before(anchor, line) { replace(anchor,line+'\n'+anchor); }
  function after(anchor, line) { replace(anchor,anchor+'\n'+line); }

  after('const task=readSpriteResource(async()=>{',
    "        const job=svgProbe.start('sprite source');");
  after("const resource=await readImageResource(source,new URL(source).origin===location.origin?'same-origin':'cors',1048576);",
    "        svgProbe.point(job,'bytes',{bytes:resource?.data.length ?? 0});");
  after("const document=new DOMParser().parseFromString(text,'image/svg+xml'),svg=document.documentElement;",
    "        svgProbe.point(job,'parsed');");
  before('        return {svg,view};',"        svgProbe.point(job,'validated');");

  after('const group=spriteCohort(source);group.pending++;',
    "      const job=svgProbe.start('sprite crop'); svgProbe.crops.set(entry,job);");
  after('resource.then(image=>image&&decodeSpriteCrop(async()=>{',
    "        svgProbe.point(job,'preparationStart');");
  const blob = "const url=URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)],{type:'image/svg+xml'}));";
  if (spriteSerialization!=='stock') {
    replace([
      '        const svg=image.svg.cloneNode(true),[x,y,w,h]=image.view;',
      "        svg.setAttribute('width',width);svg.setAttribute('height',height);",
      "        svg.setAttribute('viewBox',`${x-left*w/dimensions[0]} ${y-top*h/dimensions[1]} ${width*w/dimensions[0]} ${height*h/dimensions[1]}`);",
      "        svg.setAttribute('preserveAspectRatio','none');",
      '        '+blob
    ].join('\n'),[
      '        const [x,y,w,h]=image.view;',
      '        const viewBox=`${x-left*w/dimensions[0]} ${y-top*h/dimensions[1]} ${width*w/dimensions[0]} ${height*h/dimensions[1]}`;',
      '        const serializeStock=()=>{',
      '          const svg=image.svg.cloneNode(true);',
      "          svg.setAttribute('width',width);",
      "          svg.setAttribute('height',height);",
      "          svg.setAttribute('viewBox',viewBox);",
      "          svg.setAttribute('preserveAspectRatio','none');",
      '          return new XMLSerializer().serializeToString(svg);',
      '        };',
      '        const shared=serializeSharedSprite(image,width,height,viewBox);',
      '        job.shared=shared!==null;',
      ...(spriteSerialization==='verify'?['        job.byteIdentical=shared===serializeStock();']:[]),
      "        const url=URL.createObjectURL(new Blob([shared ?? serializeStock()],{type:'image/svg+xml'}));"
    ].join('\n'));
    before('  requestPreset();\n})();',
      '  const serializeSharedSprite = ('+installSpriteSerializer.toString()+')();');
  }
  after(spriteSerialization==='stock'?blob:
    "const url=URL.createObjectURL(new Blob([shared ?? serializeStock()],{type:'image/svg+xml'}));",
    "        svgProbe.point(job,'prepared');");
  after('await Promise.race([probe.decode(),new Promise((_,reject)=>{timeout=setTimeout(reject,2000)})]);',
    "          svgProbe.point(job,'decoded');");
  after('const pixels=context.getImageData(0,0,width,height).data;',
    "          svgProbe.point(job,'sampled');");
  before('        group.pending--;group.ready.add(entry);',
    "        svgProbe.point(job,'ready',{eligible:Boolean(entry.ink)});");
  after('      for (const entry of group.ready) {', "        svgProbe.point(svgProbe.crops.get(entry),'published');");
  replace('    if(!disabled)return glyphContrastFilter(entry.ink,backdrop);',[
    '    if (!disabled) {',
    '      const filter=glyphContrastFilter(entry.ink,backdrop);',
    "      if (filter) svgProbe.expect(parent,'sprite paint');",
    '      return filter;',
    '    }'
  ].join('\n'));

  replace('async function recolorWordmarkSvg(text,data,backdrop) {','async function recolorWordmarkSvg(text,data,backdrop,job) {');
  before("    const svg=new DOMParser().parseFromString(text,'image/svg+xml').documentElement,nodes=[svg,...svg.querySelectorAll('*')];",
    "    svgProbe.point(job,'staticChecked');");
  after("    const svg=new DOMParser().parseFromString(text,'image/svg+xml').documentElement,nodes=[svg,...svg.querySelectorAll('*')];",
    "    svgProbe.point(job,'parsed');");
  before('        const ink=gradientColor(value,true);',"        const inkJob=job && svgProbe.start('wordmark ink');");
  after('        const ink=gradientColor(value,true);',"        svgProbe.point(inkJob,'converted');");
  if (literalBlack) replace('const ink=gradientColor(value,true);',
    "const ink=value.toLowerCase()==='black' ? [0,0,0,1] : gradientColor(value,true);");
  before('        if(repaired)candidates.push({index,property,ink:rgba(repaired)});',"        svgProbe.point(inkJob,'contrasted');");
  before('    if(!candidates.length)return;\n    const without=svg.cloneNode(true),mask=svg.cloneNode(true);',
    "    svgProbe.point(job,'candidates',{candidateCount:candidates.length});");
  after('    const pixels=async image=>{', "      const maskJob=job && svgProbe.start('wordmark mask');");
  after('probe.src=`data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(image))}`;',
    "      svgProbe.point(maskJob,'prepared');");
  after('await Promise.race([probe.decode(),new Promise((_,reject)=>{timer=setTimeout(reject,2000)})]);',
    "        svgProbe.point(maskJob,'decoded');");
  replace('        return context.getImageData(0,0,width,height).data;',[
    '        const rgbaPixels=context.getImageData(0,0,width,height).data;',
    "        svgProbe.point(maskJob,'sampled');",
    '        return rgbaPixels;'
  ].join('\n'));
  after('const [below,ink]=await Promise.all([pixels(without),pixels(mask)]);',"    svgProbe.point(job,'masksReady');");
  before('    for(const candidate of candidates)shapes[candidate.index].setAttribute(candidate.property,candidate.ink);',
    "    svgProbe.point(job,'proved');");
  before("      const resource = await readImageResource(source.href, 'same-origin', 32768);",
    "      const job=svgProbe.start('wordmark source');");
  replace('      return recolorWordmarkSvg(new TextDecoder().decode(resource.data), resource.data, backdrop);',[
    "      svgProbe.point(job,'bytes',{bytes:resource.data.length});",
    '      const replacement=await recolorWordmarkSvg(new TextDecoder().decode(resource.data), resource.data, backdrop,job);',
    "      svgProbe.point(job,'ready',{eligible:Boolean(replacement)});",
    '      return replacement;'
  ].join('\n'));
  before('    return paint ? `content: ${paint} / ${JSON.stringify(image.alt.replace(/\\s+/g, \' \'))} !important;` : \'\';',
    "    if (paint) svgProbe.expect(image,'wordmark paint');");
  after('      element.setAttribute(marker, entry.token);','      svgProbe.applied(element);');
  before('  requestPreset();\n})();',
    '  const svgProbe = ('+installSvgProbe.toString()+')();');
  return source;
}
