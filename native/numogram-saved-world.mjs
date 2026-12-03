const savedWorld = await fetch('/api/numo/reference/world').then(r=>r.ok?r.json():null).catch(()=>null);
export default savedWorld;
