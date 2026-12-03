import re,json,collections
L=open('pg.txt').read().replace('\f','').split('\n')
sec='';prod=None;items=[];bad=[];anom=[]
for k,l in enumerate(L):
    m=re.match(r'^Print Media / (.+?)\s*$',l)
    if m:sec=m.group(1);continue
    m=re.match(r'^\s+(\S+) \| (.+?)(?:\s{3,}This product.*)?$',l)
    if m:
        prod=[m.group(1),m.group(2).strip()]
        # continuation line for long names (next line, not blank, not description)
        n=L[k+1]
        if n.strip() and n.startswith('  ') and not n.startswith('   ') and False:pass
        continue
    m=re.match(r'^\s+(\S+)\s+(Stocked|Not Stocked)\s+(\d* ?\w+)\s+(\d+mm|N/A)\s+(\d+(?:\.\d+)?m|N/A)\s+([\d,.]+)\s+([\d,.]+)',l)
    if not m:
        if re.match(r'^\s+\S+/\S+\s+(Stocked|Not Stocked)',l):bad.append(l)
        continue
    code,stock,unit,w,ln,price,sq=m.groups();price=float(price.replace(',',''));sq=float(sq)
    pn=prod[1] if prod else code
    s=sec.lower();n=pn.lower()
    if code.startswith('LAM') or 'laminat' in n:cat='Overlaminates'
    elif 'glass graphics' in s:cat='Window Film'
    elif 'architectural' in s:cat='Architectural'
    elif 'roller banner' in n or 'cassette' in n:cat='Display Stands'
    else:cat='Digital Media'
    it={'supplier':'Papergraphics','code':code,'desc':sec+(' · '+pn if False else ''),'series':sec,'cat':cat,'retail':None}
    if unit.strip()=='Each' or w=='N/A':
        it.update(unit='each',pack='each',w=None,h=None,cost=price,src=f'£{price:.2f} each',name=pn+' ('+code.split('/')[-1]+')')
    else:
        wm=float(w[:-2]);lm=float(ln[:-1]);cost=round(price/(wm/1000*lm),4)
        if abs(cost-sq)>0.02:anom.append((code,cost,sq))
        it.update(unit='area',pack='roll',w=int(wm),h=int(lm*1000),cost=cost,src=f'£{price:.2f} per {lm:g} m roll',name=f'{pn} {int(wm)}mm x {lm:g}m')
    it['desc']=pn
    if stock=='Not Stocked':it['desc']+=' (not stocked)'
    items.append(it)
seen=collections.Counter()
for i in items:
    k='Papergraphics|'+i['code'];seen[k]+=1;i['id']=k+('#%d'%seen[k] if seen[k]>1 else '')
json.dump(items,open('../site/papergraphics.json','w'),separators=(',',':'),ensure_ascii=False)
print(len(items),collections.Counter(i['cat'] for i in items),'bad',bad,'anom',anom)
for i in items[::9]:print(i['code'],'|',i['name'],'|',i['cat'],'|',i['cost'],'|',i['src'])
