"""A numeric-blind Resolver interface; arithmetic remains in engine.verify."""
from typing import Protocol
from .model_adapter import FakeAdapter,adapter
from .protocol import RESOLVER_SCHEMA,resolver_response
from .sanitizer import sanitize,restore
from .resolver import validate_resolution
from .common import CheckError

class Resolver(Protocol):
    def resolve(self,request:dict)->tuple[dict,dict]: ...

class AdapterResolver:
    def __init__(self,transport=None):self.transport=transport or adapter()
    def resolve(self,request):
        answer,metadata=self.transport.call(request,RESOLVER_SCHEMA,'resolver')
        resolver_response(answer)
        return answer,metadata

class FakeResolver(AdapterResolver):
    def __init__(self,cache_dir='bench/cache'):super().__init__(FakeAdapter(cache_dir))

def resolve_claim(resolver,claim,data,contract):
    payload,book=sanitize(claim,data,contract,'standard')
    answer,metadata=resolver.resolve(payload)
    resolved=restore(answer,book);validate_resolution(resolved,data,contract)
    return resolved,metadata

def mappings(resolver,result,data,contract):
    resolved={};records=[]
    for claim,finding in zip(result['claims'],result['findings']):
        if finding['reason_code']!='mapping_ambiguous':continue
        record={'claim_id':claim['claim_id']}
        try:
            mapping,metadata=resolve_claim(resolver,claim,data,contract)
            resolved[claim['claim_id']]=mapping;record.update(metadata)
        except CheckError as exc:record['error']=exc.code
        records.append(record)
    return resolved,records
