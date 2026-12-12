USE wuerp_vnrd;

SET ANSI_NULLS ON;


GO
SET QUOTED_IDENTIFIER ON;


GO
CREATE TABLE [dbo].[ta_brand] (
	[keyid]					INT				NOT NULL,
	[isactive]				CHAR (1)			NOT NULL,
	[created]				DATETIME			NOT NULL,
	[user_code_created]	NVARCHAR (20)	NULL,
	[updated]				DATETIME			NULL,
	[user_code_updated]	NVARCHAR (20)	NULL,
	[custbrand_id]			NVARCHAR (20)	NOT NULL,
	[cust_code]				NVARCHAR (20)	NOT NULL,
	[brand_code]			NVARCHAR (20)	NOT NULL,
	[brand_code_swdb]		NVARCHAR (20)	NULL,
	[brand_name]			NVARCHAR (100)	NOT NULL,
	[brand_ename]			NVARCHAR (100)	NULL,
	[type_losscount]		NVARCHAR (20)	NOT NULL,
	[remark]					NTEXT				NULL,
	[syncmark]				NVARCHAR (50)	NULL,
	[swapmark]				CHAR (1)			NULL,
	[isdisabled]			BIT				NOT NULL,
	[disable_time]			DATETIME			NULL,
	[user_name_created]	NVARCHAR (50)	NULL,
	[user_name_updated]	NVARCHAR (50)	NULL,
	[contact_emp]			NVARCHAR (20)	NULL,
	[factory_code]			NVARCHAR (100)	NULL,
	[remark_other]			NTEXT				NULL
) ON [PRIMARY] TEXTIMAGE_ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE CLUSTERED INDEX [ClusteredIndex-20250814-151939]
	ON [dbo].[ta_brand]([brand_code] ASC) WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [IX_ta_brand_CustBrandId]
	ON [dbo].[ta_brand]([custbrand_id] ASC, [isactive] ASC)
	INCLUDE([brand_name]) WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];