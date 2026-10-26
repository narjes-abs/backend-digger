Storage layer: generic create/read/update/delete over the vector store and the BM25 index. Knows nothing about who calls it. Thread-safe. Database files live in data/db/, never here.
