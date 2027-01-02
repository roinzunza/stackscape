class Item(BaseModel):
    title: str
    quantity: int

@app.post('/webhook', response_model=Item)
async def receive(item: Item):
    return await requests.post('https://example.invalid/event')
