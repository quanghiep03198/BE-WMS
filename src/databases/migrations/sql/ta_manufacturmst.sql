USE wuerp_vnrd;

SET ANSI_NULLS ON;


GO
SET QUOTED_IDENTIFIER ON;


GO
CREATE TABLE [dbo].[ta_manufacturmst] (
	[keyid]						INT					NOT NULL,
	[isactive]					CHAR (1)				NOT NULL,
	[created]					DATETIME				NOT NULL,
	[user_code_created]		NVARCHAR (20)		NULL,
	[user_name_created]		NVARCHAR (50)		NULL,
	[updated]					DATETIME				NULL,
	[user_code_updated]		NVARCHAR (20)		NULL,
	[user_name_updated]		NVARCHAR (50)		NULL,
	[cofactory_code]			NVARCHAR (20)		NOT NULL,
	[custbrand_id]				NVARCHAR (20)		NOT NULL,
	[mo_no]						NVARCHAR (20)		NOT NULL,
	[mo_date]					DATE					NOT NULL,
	[status_production]		NVARCHAR (20)		NOT NULL,
	[status_outstore]			NVARCHAR (20)		NOT NULL,
	[mo_cancel]					BIT					NOT NULL,
	[mat_code]					NVARCHAR (20)		NULL,
	[mo_sumqty]					NUMERIC (16, 4)	NOT NULL,
	[mo_sumprerqty]			NUMERIC (16, 4)	NOT NULL,
	[mo_sumstockqty]			NUMERIC (16, 4)	NOT NULL,
	[mo_sumcancelqty]			NUMERIC (16, 4)	NOT NULL,
	[mo_totalqty]				NUMERIC (16, 4)	NOT NULL,
	[mo_cutting_qty]			NUMERIC (16, 4)	NOT NULL,
	[mo_needlecar_qty]		NUMERIC (16, 4)	NOT NULL,
	[mo_forming_qty]			NUMERIC (16, 4)	NOT NULL,
	[mo_package_qty]			NUMERIC (16, 4)	NOT NULL,
	[mo_suminstqty]			NUMERIC (16, 4)	NOT NULL,
	[mo_suminstdate]			DATE					NULL,
	[mo_sumotstqty]			NUMERIC (16, 4)	NOT NULL,
	[mo_sumotstdate]			DATE					NULL,
	[so_note1]					NTEXT					NULL,
	[upload_file_note1]		NVARCHAR (100)		NULL,
	[upload_path_note1]		NVARCHAR (255)		NULL,
	[so_note2]					NTEXT					NULL,
	[upload_file_note2]		NVARCHAR (100)		NULL,
	[upload_path_note2]		NVARCHAR (255)		NULL,
	[so_note3]					NTEXT					NULL,
	[upload_file_note3]		NVARCHAR (100)		NULL,
	[upload_path_note3]		NVARCHAR (255)		NULL,
	[so_note4]					NTEXT					NULL,
	[upload_file_note4]		NVARCHAR (100)		NULL,
	[upload_path_note4]		NVARCHAR (255)		NULL,
	[so_note5]					NTEXT					NULL,
	[upload_file_note5]		NVARCHAR (100)		NULL,
	[upload_path_note5]		NVARCHAR (255)		NULL,
	[so_note6]					NTEXT					NULL,
	[upload_file_note6]		NVARCHAR (100)		NULL,
	[upload_path_note6]		NVARCHAR (255)		NULL,
	[so_note8]					NTEXT					NULL,
	[upload_file_note8]		NVARCHAR (100)		NULL,
	[upload_path_note8]		NVARCHAR (255)		NULL,
	[so_note9]					NTEXT					NULL,
	[upload_file_note9]		NVARCHAR (100)		NULL,
	[upload_path_note9]		NVARCHAR (255)		NULL,
	[so_note10]					NTEXT					NULL,
	[upload_file_note10]		NVARCHAR (100)		NULL,
	[upload_path_note10]		NVARCHAR (255)		NULL,
	[status_purchplan]		NVARCHAR (20)		NOT NULL,
	[status_approve]			NVARCHAR (20)		NOT NULL,
	[status_prodform]			NVARCHAR (20)		NOT NULL,
	[status_approve_pdfm]	NVARCHAR (20)		NOT NULL,
	[status_purchase]			NVARCHAR (20)		NOT NULL,
	[status_picking]			NVARCHAR (20)		NOT NULL,
	[status_proclist]			NVARCHAR (20)		NOT NULL,
	[status_operlist]			NVARCHAR (20)		NOT NULL,
	[record_datachange]		NVARCHAR (100)		NOT NULL,
	[employee_code_approve]	NVARCHAR (20)		NULL,
	[employee_name_approve]	NVARCHAR (50)		NULL,
	[approve_date]				DATE					NULL,
	[dept_code]					NVARCHAR (20)		NOT NULL,
	[dept_name]					NVARCHAR (50)		NOT NULL,
	[yss_import_prodform]	BIT					NOT NULL,
	[yss_import_purchplan]	BIT					NOT NULL,
	[remark]						NTEXT					NULL
) ON [PRIMARY] TEXTIMAGE_ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [IX_manufacturmst_mo_no]
	ON [dbo].[ta_manufacturmst]([mo_no] ASC)
	INCLUDE([isactive], [created], [mat_code], [mo_sumqty], [mo_totalqty]) WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [IX_ta_manufacturmst_isactive_matcode_created]
	ON [dbo].[ta_manufacturmst]([isactive] ASC, [mat_code] ASC, [created] ASC)
	INCLUDE([mo_no]) WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];