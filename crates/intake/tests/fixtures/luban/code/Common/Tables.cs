using Luban;
using cfg.item;

namespace cfg;

public partial class Tables
{
	public TbItem TbItem { get; }

	public Tables(System.Func<string, ByteBuf> loader)
	{
		TbItem = new TbItem(loader("item_tbitem"));
	}
}
