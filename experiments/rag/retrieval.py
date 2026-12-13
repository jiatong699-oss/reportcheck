"""Finding the table and the rows a number comes from: keyword search (BM25), vector search, and the two fused.

Built on langchain-core only: Document, the BaseRetriever and Embeddings interfaces, InMemoryVectorStore and a
runnable that runs both searches and fuses them. langchain-community is no longer maintained (2026), so BM25
(rank_bm25) and the embedding model (fastembed, run locally) are plugged in through core's interfaces here.
"""

import os
import re
from functools import cached_property

from langchain_core.callbacks import CallbackManagerForRetrieverRun
from langchain_core.documents import Document
from langchain_core.embeddings import Embeddings
from langchain_core.retrievers import BaseRetriever
from langchain_core.runnables import RunnableLambda, RunnableParallel
from langchain_core.vectorstores import InMemoryVectorStore
from rank_bm25 import BM25Okapi

from corpus import Table

MODEL = 'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2'
RRF_K = 60  # the constant of reciprocal rank fusion; 60 is the value from the original paper
METHODS = ('bm25', 'vector', 'hybrid')

_TOKEN = re.compile(r'[a-z]+|\d+(?:\.\d+)?|[㐀-鿿]+')


def tokens(text: str) -> list[str]:
    """Words and numbers as they are; Chinese, which has no spaces, as single characters and pairs of characters."""
    out = []
    for t in _TOKEN.findall(text.lower()):
        if '㐀' <= t[0] <= '鿿':
            out += list(t) + [t[i : i + 2] for i in range(len(t) - 1)]
        else:
            out.append(t)
    return out


class LocalEmbeddings(Embeddings):
    """A multilingual sentence model run on this machine through fastembed (ONNX, no GPU, no account)."""

    def __init__(self, model: str = MODEL):
        from fastembed import TextEmbedding

        # RAG_MODEL_CACHE keeps the downloaded model (about 220 MB) out of the temporary folder.
        self.model = TextEmbedding(model, cache_dir=os.environ.get('RAG_MODEL_CACHE'))

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        return [v.tolist() for v in self.model.embed(texts)]

    def embed_query(self, text: str) -> list[float]:
        return self.embed_documents([text])[0]


class BM25Retriever(BaseRetriever):
    """Every document ranked by BM25 over tokens()."""

    docs: list[Document]

    @cached_property
    def index(self) -> BM25Okapi:
        return BM25Okapi([tokens(d.page_content) for d in self.docs])

    def _get_relevant_documents(self, query: str, *, run_manager: CallbackManagerForRetrieverRun) -> list[Document]:
        scores = self.index.get_scores(tokens(query))
        return [self.docs[i] for i in sorted(range(len(self.docs)), key=lambda i: -scores[i])]


def fuse(ranked: dict[str, list[Document]]) -> list[Document]:
    """Reciprocal rank fusion: a document's score is the sum of 1 / (60 + rank) over the lists it appears in."""
    score: dict[str, float] = {}
    by_id: dict[str, Document] = {}
    for docs in ranked.values():
        for rank, d in enumerate(docs, 1):
            score[d.id] = score.get(d.id, 0) + 1 / (RRF_K + rank)
            by_id[d.id] = d
    return [by_id[i] for i in sorted(score, key=lambda i: -score[i])]


class Index:
    """One kind of piece (table cards, or rows) searchable three ways. Each search returns every piece, best first."""

    def __init__(self, docs: list[Document], embeddings: Embeddings):
        store = InMemoryVectorStore(embeddings)
        store.add_documents(docs)
        bm25 = BM25Retriever(docs=docs)
        vector = store.as_retriever(search_kwargs={'k': len(docs)})
        self.search = {
            'bm25': bm25,
            'vector': vector,
            'hybrid': RunnableParallel(bm25=bm25, vector=vector) | RunnableLambda(fuse),
        }

    def rank(self, method: str, query: str) -> list[Document]:
        return self.search[method].invoke(query)


class Search:
    """Which tables, and which rows, a sentence of a report most likely comes from."""

    def __init__(self, tables: list[Table], embeddings: Embeddings | None = None):
        embeddings = embeddings or LocalEmbeddings()
        cards = [Document(t.card(), id=t.id, metadata={'table': t.id}) for t in tables]
        rows = [Document(t.row_text(k), id=f'{t.id}#{k}', metadata={'table': t.id, 'row': k}) for t in tables for k in range(len(t.rows))]
        self.cards = Index(cards, embeddings)
        self.rows_index = Index(rows, embeddings)

    def tables(self, method: str, query: str) -> list[str]:
        return [d.metadata['table'] for d in self.cards.rank(method, query)]

    def rows(self, method: str, query: str, within: list[str] | None = None) -> list[tuple[str, int]]:
        """Rows best first, from every table or only from the tables given."""
        found = [(d.metadata['table'], d.metadata['row']) for d in self.rows_index.rank(method, query)]
        return [r for r in found if within is None or r[0] in within]
