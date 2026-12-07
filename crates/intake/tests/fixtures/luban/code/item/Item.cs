using Luban;

namespace cfg.item;

public sealed class Item : BeanBase
{
	public readonly int Id;

	public readonly string Name;

	public readonly int Price;

	public Item(ByteBuf _buf)
	{
		Id = _buf.ReadInt();
		Name = _buf.ReadString();
		Price = _buf.ReadInt();
	}

	public static Item DeserializeItem(ByteBuf _buf)
	{
		return new Item(_buf);
	}
}
