using System.Collections.Generic;
using Luban;

namespace cfg.item;

public class TbItem
{
	private readonly Dictionary<int, Item> _dataMap;

	private readonly List<Item> _dataList;

	public TbItem(ByteBuf _buf)
	{
		_dataMap = new Dictionary<int, Item>();
		_dataList = new List<Item>();
		for (int num = _buf.ReadSize(); num > 0; num--)
		{
			Item item = Item.DeserializeItem(_buf);
			_dataList.Add(item);
			_dataMap.Add(item.Id, item);
		}
	}
}
