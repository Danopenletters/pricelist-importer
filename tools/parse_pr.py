import re,json,collections
L=open('pr.txt').read().replace('\f','').split('\n')
def money(s):return float(s.replace(',',''))
# index names
idx=set()
for l in L[:260]:
    m=re.match(r'^(\S.*?)\s{2,}(\d+)\s*$',l)
    if m:idx.add(m.group(1).strip())
def cat(section,group,desc):
    s=section.lower();g=(group+' '+desc).lower()
    if 'aluminium composite' in s:return 'ACM Sheet'
    if 'acrylic' in s:return 'Acrylic Sheet'
    if 'fluted' in s:return 'Correx - Fluted Board'
    if s.startswith('display sheets') or 'thermoplastics' in s:return 'Other Stock Substrates'
    if 'laminate' in s:return 'Overlaminates'
    if 'banner' in s or 'roll up' in s or 'magnetic' in s:return 'Digital Media'
    if s.startswith('wf'):return 'Digital Media'
    if 'office paper' in s:return None
    return 'Accessories'
def nice(d):
    out=[]
    for w in d.split():
        if re.search(r'\d',w) or len(w)<=3 or w in('PVC','PETG','PMMA','ACM'):out.append(w)
        else:out.append(w.capitalize())
    return ' '.join(out)
items=[];section='';group='';mode=None;skipped=collections.Counter()
for l in L:
    m=re.match(r'^(\S.*?)\s{2,}0121 3137444',l)
    if m:section=m.group(1).strip();continue
    if l.strip() in idx and not re.match(r'^\S+\s{2,}\d+$',l):
        t=l.strip()
        if t in idx and ' - ' in t and t.split(' - ')[0] in('Display Sheets','Thermoplastics','Packaging Products for Print','WF'):section=t
        group=t;continue
    h=re.match(r'^\s*Item Code\s+Description.*?(GBP.*)$',l)
    if h:
        t=h.group(1);mode='roll' if 'Roll' in t else 'sheet' if 'Per Sheet' in t else 'hundred' if '100' in t else 'unit' if 'Unit' in t else 'other';continue
    m=re.match(r'^([A-Z0-9][A-Za-z0-9/\-\._]*)\s{2,}(\S.*?)\s{2,}(.*)$',l)
    if not m or not mode or l.strip().startswith('Date '):continue
    code,desc,tail=m.groups()
    if re.match(r'^_+$',code):continue
    c=cat(section,group,desc)
    if c is None or mode=='other':skipped[section]+=1;continue
    it={'supplier':'Premier','code':code,'name':nice(desc),'desc':group,'series':section,'cat':c,'retail':None}
    if mode=='unit':
        pm=re.search(r'([\d,]+\.\d\d)\s*$',tail)
        if not pm:continue
        p=money(pm.group(1));it.update(unit='each',pack='each',w=None,h=None,cost=p,src=f'£{p:.2f} per unit')
    else:
        pm=re.search(r'(\d+(?:\.\d+)?) x (\d+(?:\.\d+)?)\s+([\d,]+)\s+([\d,]+\.\d\d)\s*$',tail)
        if not pm:skipped['norow:'+code]+=1;continue
        a,b,pack,price=float(pm.group(1)),float(pm.group(2)),pm.group(3),money(pm.group(4))
        if mode=='roll':
            w=a;ln=b;cost=round(price/(w/1000*ln),4)
            it.update(unit='area',pack='roll',w=int(w),h=int(ln*1000),cost=cost,src=f'£{price:.2f} per {ln:g} m roll')
        else:
            per=price/100 if mode=='hundred' else price
            w,hh=int(a),int(b);cost=round(per/(w*hh/1e6),4)
            it.update(unit='area',pack='each',w=w,h=hh,cost=cost,src=f'£{per:.2f} per sheet' if mode=='sheet' else f'£{price:.2f} per 100 sheets')
    items.append(it)
seen=collections.Counter()
for i in items:
    k='Premier|'+i['code'];seen[k]+=1;i['id']=k+('#%d'%seen[k] if seen[k]>1 else '')
nm=collections.Counter(i['name'] for i in items)
for i in items:
    if nm[i['name']]>1:i['name']+=f" ({i['code']})"
json.dump(items,open('../site/premier.json','w'),separators=(',',':'),ensure_ascii=False)
print(len(items),collections.Counter(i['cat'] for i in items),dict(skipped))
for i in items[::28]:print(i['code'],'|',i['name'],'|',i['cat'],'|',i['cost'],'|',i['src'],'|',i['series'][:25],'|',i['desc'])
