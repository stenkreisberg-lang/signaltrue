"""Generate a local reverse index. Never include event values or credentials."""
import re, subprocess, collections
files = subprocess.check_output(['git','ls-files','backend/models','backend/services','backend/routes','backend/jobs','backend/utils','src'],text=True).splitlines()
hits = collections.defaultdict(list)
for path in files:
    if not path.endswith(('.js','.jsx','.ts','.tsx')) or 'test' in path.lower(): continue
    for line, text in enumerate(open(path,errors='ignore'),1):
        for token in set(re.findall(r'\b[A-Za-z_][\w]{1,63}', text)):
            if re.search('metric|score|ratio|index|bdi|meeting|calendar|response|retention|overload|execution|backtoback|afterhours|focus|message|email|sent|hours|latency|coverage|workload|fragment|participation|baseline|trend|recovery|drift|contributor',token,re.I):
                hits[token].append(f'{path}:{line}')
for token in sorted(hits): print(token, *hits[token], sep='\t')
