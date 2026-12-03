import pdfplumber,glob,re,json,collections
D='/mnt/user-data/attachments/c6d8dccb-27ae-5f77-adb0-c251eacc7ff5/'
FILES={'acc':glob.glob(D+'*Accessories*.pdf')[0],'arch':glob.glob(D+'*Arcitectual*.pdf')[0],'sign':glob.glob(D+'*Coloured*.pdf')[0],'dm':glob.glob(D+'*Digital*.pdf')[0]}
FILE_NAMES={'acc':'Accessories (11/06/2026)','arch':'Architectural and Window Films (29/07/2026)','sign':'Coloured Signage and Wrap (06/08/2026)','dm':'Digital Media (03/08/2026)'}
STOP=('Order Information','All prices','Delivery','Orders under','Upgrade','Customer Returns','*part','Click here','Clarity rating','Compatible','Adhesive type','Removability','Internal/external','Print compat','Release liner')
price_re=re.compile(r'£\s*([\d,]+(?:\.\d+)?)')
def money(s):
    m=price_re.search(s or '');return float(m.group(1).replace(',','')) if m else None
def numf(s):
    s=(s or '').strip()
    try:return float(s)
    except:return None
def clean(s):return re.sub(r'\s+',' ',(s or '').replace('\n',' ')).strip()
def category(key,section,series):
    t=(section or '')+' '+(series or '')
    if key=='acc':return 'Application Tape' if re.search('Application Tape',section or '') else 'Accessories'
    if key=='dm':return 'Digital Media'
    if key=='arch':return 'Window Film' if re.search(r'window|etch|drywipe|perforated|clarity',t,re.I) else 'Architectural'
    if key=='sign':return 'Wrapping Vinyl' if re.search('Colour Change',section or '') else 'Sign Vinyl'
items=[];anom=[]
def add(key,code,desc,series,section,w,l,price,given_sq,thick='',lin=None):
    cat=category(key,section,series)
    wnum=numf(w);lnum=numf(l)
    each=False
    if w is None or wnum is None or str(w).lower().endswith('cm'):each=True
    if str(l or '').strip().upper()=='N/A' and not each: lnum=1.0
    if not each and (lnum is None or lnum<=0):each=True
    d=clean(desc)
    it={'supplier':'Spandex','code':code or '','desc':clean(series or ''),'series':clean(section or ''),'cat':cat,'retail':None,'rawdesc':d,'file':FILE_NAMES[key]}
    if each:
        it.update(unit='each',pack='each',w=None,h=None,cost=price,src=f'£{price:.2f} each',name=d[:100])
    else:
        h=int(round(lnum*1000))
        per_m=lin if lin else price/lnum
        cost=round(per_m/(wnum/1000),4)
        if lin and abs(price-lin)<0.005 and lnum>1: srcp=f'£{lin:.2f} per metre, {("%g"%lnum)} m roll'
        elif abs(lnum-1)<1e-9: srcp=f'£{price:.2f} per linear metre'
        else: srcp=f'£{price:.2f} per {("%g"%lnum)} m roll'
        if abs(lnum-1)<1e-9: pk='per lm';nm=f'{d} {int(wnum)}mm per lm'
        else: pk='roll';nm=f'{d} {int(wnum)}mm x {("%g"%lnum)}m'
        if key=='sign' and series:
            sh=series.split(' - ')[0].strip()
            if sh.split()[0].lower().strip('®™') not in d.lower():nm=f'{sh} {nm}'
        it.update(unit='area',pack=pk,w=int(wnum),h=h,cost=cost,src=srcp,name=nm)
        chk=price/(wnum/1000*lnum)
        if given_sq and abs(cost-given_sq)>0.03:anom.append((key,code,nm,cost,given_sq))
    if thick and thick!='-':it['desc']=(it['desc']+'; '+thick).strip('; ')
    items.append(it)

def runs_for_row(pg,bbox,desc_x0,desc_x1):
    x0,top,x1,bottom=bbox
    chs=[c for c in pg.chars if top-0.8<= (c['top']+c['bottom'])/2 <=bottom+0.8 and c['x0']<desc_x1+0.5 and c['x0']>x0-1]
    runs=[];cur=[]
    for c in chs:
        if cur and (c['x0']<cur[-1]['x0']-1.5 or c['x0']-cur[-1]['x1']>3 or abs(c['top']-cur[-1]['top'])>2.5):
            runs.append(cur);cur=[]
        cur.append(c)
    if cur:runs.append(cur)
    code=[];desc=[]
    for r in runs:
        t=''.join(c['text'] for c in r)
        (code if r[0]['x0']<desc_x0-3 else desc).append(t)
    return clean(' '.join(code)),clean(' '.join(desc))
def handle_tb(key,pg,tb,state):
    rows=tb.extract();ncols=max(len(r) for r in rows)
    for ri,r in enumerate(rows):
        cells=[clean(c) for c in r]+['']*(10-len(r))
        if not any(cells):continue
        first=cells[0] or cells[1]
        if cells[0] in('Product Code','Pricing Code'):continue
        if re.search(r'order\.uk@|Call:|Signs Express|^\d\d/\d\d/\d{4}',' '.join(cells)):continue
        if any(first.startswith(s) for s in STOP):state['block']=[];continue
        labels=' '.join(cells[2:])
        if 'Width' in labels and not price_re.search(labels):
            state['section']=first;state['series']=None;state['block']=[];continue
        pr_idx=None
        for i,c in enumerate(cells):
            if i>=2 and price_re.search(c):pr_idx=i;break
        if pr_idx is None:
            if first and not any(cells[2:]):state['block'].append(first)
            continue
        blk=state['block']
        if blk:
            if len(blk)>=2 and key=='arch':state['section']=blk[0];state['series']=blk[-1]
            else:state['series']=blk[-1]
            state['block']=[]
        row=tb.rows[ri];cb=row.cells
        dx0,dx1=(cb[1][0],cb[1][2]) if len(cb)>1 and cb[1] else (101.5,391)
        code,desc=runs_for_row(pg,row.bbox,dx0,dx1)
        if not desc:desc=cells[1];code=code or cells[0]
        if ncols>=10:
            w,thick,roll,price,sq=cells[2],cells[3],cells[5],money(cells[7]),money(cells[9])
            l=roll if numf(roll) else 'N/A'
            add(key,code,desc,state['series'],state['section'],w,l,price,sq,thick,money(cells[8]))
        else:
            w,l=cells[2],cells[3];price=money(cells[4]);sq=money(cells[6]) if len(cells)>6 else None
            add(key,code,desc,state['series'],state['section'],w,l,price,sq,'',money(cells[5]) if len(cells)>6 and key!='acc' else None)
for key in('dm','arch','acc','sign'):
    state={'section':None,'series':None,'block':[]}
    with pdfplumber.open(FILES[key]) as pdf:
        for pg in pdf.pages:
            for tb in pg.find_tables():
                handle_tb(key,pg,tb,state)

prev=None
for i in items:
    if not i['code'] and prev and prev['rawdesc']==i['rawdesc'] and prev['code']:
        i['code']=prev['code']+'-'+('%g'%(i['h']/1000 if i['h'] else 0))
    prev=i
seen={};
for i in items:
    k='Spandex|'+(i['code'] or i['name']);
    if k in seen:seen[k]+=1;k+='#'+str(seen[k])
    else:seen[k]=1
    i['id']=k;i.pop('rawdesc',None)
names=collections.Counter(i['name'] for i in items)
for i in items:
    if names[i['name']]>1:i['name']+=f" ({i['code']})" if i['code'] else ''
print(len(items))
c=collections.Counter((i['file'][:12],i['cat'],i['unit'],i['pack']) for i in items)
for k,v in sorted(c.items()):print(k,v)
print('ANOMALIES',len(anom))
for a in anom[:15]:print(a)
json.dump(items,open('spandex_raw.json','w'),ensure_ascii=False,indent=0)
for i in items[::25]:print(i['file'][:10],'|',i['code'],'|',i['name'],'|',i['cat'],'|',i['cost'],'|',i['desc'][:60],'|',i['series'][:40])
